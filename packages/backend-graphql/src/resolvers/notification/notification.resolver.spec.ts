import { Test, TestingModule } from "@nestjs/testing";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { NotFoundException } from "@nestjs/common";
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
    it("returns notification by id", async () => {
      const n = { id: "n-uuid" } as unknown as Notification;
      jest.spyOn(Notification, "findByPk").mockResolvedValue(n);
      expect(await resolver.notification("n-uuid")).toBe(n);
    });

    it("returns null when notification not found", async () => {
      jest.spyOn(Notification, "findByPk").mockResolvedValue(null);
      expect(await resolver.notification("missing")).toBeNull();
    });
  });

  describe("notifications (query)", () => {
    it("returns list of notifications", async () => {
      const list = [{ id: "n1" }] as unknown as Notification[];
      jest.spyOn(Notification, "findAll").mockResolvedValue(list);
      expect(await resolver.notifications({} as any)).toEqual(list);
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
