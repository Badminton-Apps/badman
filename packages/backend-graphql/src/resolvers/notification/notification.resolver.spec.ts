import { Test, TestingModule } from "@nestjs/testing";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { NotFoundException } from "@nestjs/common";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { Notification, Player } from "@badman/backend-database";
import { NotificationResolver } from "./notification.resolver";

describe("NotificationResolver", () => {
  let resolver: NotificationResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const buildUser = (id: string) => ({ id }) as unknown as Player;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
      ],
    }).compile();

    resolver = module.get<NotificationResolver>(NotificationResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("notification (query)", () => {
    it("returns the caller's own notification", async () => {
      const n = { id: "n-uuid", sendToId: "user-1" } as unknown as Notification;
      const findOne = jest.spyOn(Notification, "findOne").mockResolvedValue(n);

      expect(await resolver.notification(buildUser("user-1"), "n-uuid")).toBe(n);
      expect(findOne).toHaveBeenCalledWith({ where: { id: "n-uuid", sendToId: "user-1" } });
    });

    it("returns null for a notification of another player", async () => {
      // The lookup is scoped to the caller, so another player's row is never found.
      const findOne = jest.spyOn(Notification, "findOne").mockResolvedValue(null);

      expect(await resolver.notification(buildUser("user-2"), "n-uuid")).toBeNull();
      expect(findOne).toHaveBeenCalledWith({ where: { id: "n-uuid", sendToId: "user-2" } });
    });

    it.each([
      ["an anonymous caller", {}],
      ["a login without a player", { sub: "auth0|nobody" }],
    ])("returns null for %s without a lookup", async (_who, user) => {
      const findOne = jest.spyOn(Notification, "findOne");

      expect(await resolver.notification(user as unknown as Player, "n-uuid")).toBeNull();
      expect(findOne).not.toHaveBeenCalled();
    });
  });

  describe("notifications (query)", () => {
    it("returns the caller's notifications", async () => {
      const list = [{ id: "n1" }] as unknown as Notification[];
      const findAll = jest.spyOn(Notification, "findAll").mockResolvedValue(list);

      expect(await resolver.notifications(buildUser("user-1"), {} as any)).toEqual(list);
      expect(findAll.mock.calls[0][0]?.where).toEqual({ sendToId: "user-1" });
    });

    it("keeps the caller's filter but never widens it to another player", async () => {
      const findAll = jest.spyOn(Notification, "findAll").mockResolvedValue([]);

      await resolver.notifications(buildUser("user-1"), {
        where: { sendToId: "user-2", read: false },
      } as any);

      expect(findAll.mock.calls[0][0]?.where).toEqual({
        [Op.and]: [{ sendToId: "user-2", read: false }, { sendToId: "user-1" }],
      });
    });

    it.each([
      ["an anonymous caller", {}],
      ["a login without a player", { sub: "auth0|nobody" }],
    ])("returns nothing for %s without a lookup", async (_who, user) => {
      const findAll = jest.spyOn(Notification, "findAll");

      expect(await resolver.notifications(user as unknown as Player, {} as any)).toEqual([]);
      expect(findAll).not.toHaveBeenCalled();
    });
  });

  describe("encounter (field)", () => {
    it("still shows the encounter of a removed event (BAD-506)", async () => {
      // A removed event hides its encounters, but the notification about one stays.
      const encounter = { id: "e-1" };
      const getEncounter = jest.fn().mockResolvedValue(encounter);
      const n = { id: "n-1", linkId: "e-1", getEncounter } as unknown as Notification;

      expect(await resolver.encounter(n)).toBe(encounter);
      expect(getEncounter).toHaveBeenCalledWith({ paranoid: false });
    });
  });

  describe("updateNotification (mutation)", () => {
    it("throws NotFoundException when notification not found", async () => {
      jest.spyOn(Notification, "findByPk").mockResolvedValue(null);
      await expect(
        resolver.updateNotification({ id: "missing" } as any, buildUser("user-1"))
      ).rejects.toThrow(NotFoundException);
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("updates notification and commits when user is the recipient", async () => {
      const fakeNotif = {
        id: "n-uuid",
        sendToId: "user-1",
        toJSON: jest.fn().mockReturnValue({ id: "n-uuid" }),
        update: jest.fn().mockResolvedValue(undefined),
      } as unknown as Notification;
      jest.spyOn(Notification, "findByPk").mockResolvedValue(fakeNotif);
      const result = await resolver.updateNotification(
        { id: "n-uuid", read: true } as any,
        buildUser("user-1")
      );
      expect(fakeNotif.update).toHaveBeenCalledWith({ read: true }, expect.anything());
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(fakeNotif);
    });

    it("rolls back on unexpected error", async () => {
      const fakeNotif = {
        id: "n-uuid",
        sendToId: "user-1",
        toJSON: jest.fn().mockReturnValue({}),
        update: jest.fn().mockRejectedValue(new Error("db fail")),
      } as unknown as Notification;
      jest.spyOn(Notification, "findByPk").mockResolvedValue(fakeNotif);
      await expect(
        resolver.updateNotification({ id: "n-uuid", read: true } as any, buildUser("user-1"))
      ).rejects.toThrow("db fail");
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });
});

describe("NotificationResolver — declared authorization (BAD-468)", () => {
  afterEach(() => jest.restoreAllMocks());

  it("markAllNotificationsAsRead: any logged-in player, for their own notifications", async () => {
    await expect(
      authorizationOutcome(NotificationResolver, "markAllNotificationsAsRead", {})
    ).resolves.toBe("UNAUTHENTICATED");
    await expect(
      authorizationOutcome(NotificationResolver, "markAllNotificationsAsRead", {
        user: testPlayer([]),
      })
    ).resolves.toBe("allowed");
  });

  it("updateNotification: only the recipient (BAD-469)", async () => {
    const id = "11111111-2222-4333-8444-555555555555";
    jest
      .spyOn(Notification, "findByPk")
      .mockResolvedValue({ id, sendToId: "player-1" } as unknown as Notification);
    const args = { data: { id, read: true } };

    await expect(
      authorizationOutcome(NotificationResolver, "updateNotification", {
        args,
        user: testPlayer(["edit-any:player"], "player-2"),
      })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(NotificationResolver, "updateNotification", {
        args,
        user: testPlayer([], "player-1"),
      })
    ).resolves.toBe("allowed");
  });
});
