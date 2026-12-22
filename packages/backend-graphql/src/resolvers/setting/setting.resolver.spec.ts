import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import { Test, TestingModule } from "@nestjs/testing";
import { NotFoundException } from "@nestjs/common";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Sequelize } from "sequelize-typescript";
import { SettingResolver } from "./setting.resolver";
import { AdminSetting, AdminSettingUpdateInput, Player } from "@badman/backend-database";

describe("SettingResolver", () => {
  let resolver: SettingResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  beforeEach(async () => {
    mockTransaction = {
      commit: jest.fn(),
      rollback: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SettingResolver,
        {
          provide: Sequelize,
          useValue: {
            transaction: jest.fn().mockResolvedValue(mockTransaction),
          },
        },
      ],
    }).compile();

    resolver = module.get<SettingResolver>(SettingResolver);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("setting (query)", () => {
    it("should return a setting by key", async () => {
      const mockSetting = {
        id: "some-uuid",
        key: "enrollment",
        enabled: false,
        startDate: null,
        endDate: null,
      };

      jest.spyOn(AdminSetting, "findOne").mockResolvedValue(mockSetting as any);

      const result = await resolver.adminSetting("enrollment");

      expect(result).toEqual(mockSetting);
      expect(AdminSetting.findOne).toHaveBeenCalledWith({ where: { key: "enrollment" } });
    });

    it("should return null when no setting exists for the key", async () => {
      jest.spyOn(AdminSetting, "findOne").mockResolvedValue(null);

      const result = await resolver.adminSetting("nonexistent");

      expect(result).toBeNull();
    });
  });

  describe("settings (query)", () => {
    it("should return all settings", async () => {
      const mockSettings = [
        { id: "uuid-1", key: "enrollment", enabled: false },
        { id: "uuid-2", key: "transfers", enabled: true },
      ];

      jest.spyOn(AdminSetting, "findAll").mockResolvedValue(mockSettings as any);

      const result = await resolver.adminSettings();

      expect(result).toEqual(mockSettings);
      expect(AdminSetting.findAll).toHaveBeenCalledTimes(1);
    });

    it("should return empty array when no settings exist", async () => {
      jest.spyOn(AdminSetting, "findAll").mockResolvedValue([]);

      const result = await resolver.adminSettings();

      expect(result).toEqual([]);
    });
  });

  describe("updateAdminSetting authorization (declared policy)", () => {
    const call = (key: string | null, permissions: string[] | null) => {
      jest
        .spyOn(AdminSetting, "findByPk")
        .mockResolvedValue((key ? { id: "some-uuid", key } : null) as never);
      return authorizationOutcome(SettingResolver, "updateAdminSetting", {
        user: permissions ? testPlayer(permissions) : undefined,
        args: { data: { id: "some-uuid" } },
      });
    };

    it.each([
      ["enrollment", ["change:enrollment"], "allowed"],
      ["enrollment", ["change-any:encounter"], "PERMISSION_DENIED"],
      ["movingEncounters", ["change-any:encounter"], "allowed"],
      ["movingEncounters", ["change:enrollment"], "PERMISSION_DENIED"],
      ["unknown-key", ["change:enrollment", "change-any:encounter"], "PERMISSION_DENIED"],
    ] as const)("setting %s with %j: %s", async (key, permissions, outcome) => {
      await expect(call(key, [...permissions])).resolves.toBe(outcome);
    });

    it("refuses an anonymous caller", async () => {
      await expect(call("enrollment", null)).resolves.toBe("UNAUTHENTICATED");
    });

    it("refuses a setting that does not exist", async () => {
      await expect(call(null, ["change:enrollment"])).resolves.toBe("PERMISSION_DENIED");
    });
  });

  describe("updateAdminSetting (mutation)", () => {
    const mockUser = (hasPermission: boolean) =>
      ({
        hasAnyPermission: jest.fn().mockResolvedValue(hasPermission),
      }) as unknown as Player;

    it("should throw NotFoundException when setting does not exist", async () => {
      const user = mockUser(true);
      const updateData = { id: "some-uuid", enabled: true } as any;

      jest.spyOn(AdminSetting, "findByPk").mockResolvedValue(null);

      await expect(resolver.updateAdminSetting(user, updateData)).rejects.toThrow(
        NotFoundException
      );

      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("should throw NotFoundException when no permissions are configured for the setting key", async () => {
      const user = mockUser(true);
      const updateData = { id: "some-uuid", enabled: true } as any;

      const mockSettingInstance = {
        key: "unknown-key",
        update: jest.fn(),
      };

      jest.spyOn(AdminSetting, "findByPk").mockResolvedValue(mockSettingInstance as any);

      await expect(resolver.updateAdminSetting(user, updateData)).rejects.toThrow(
        NotFoundException
      );

      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("should update and commit when authorized and setting exists", async () => {
      const user = mockUser(true);
      const updateData = { id: "some-uuid", enabled: true } as any;

      const updatedSetting = { ...updateData, key: "enrollment", startDate: null, endDate: null };
      const mockSettingInstance = {
        key: "enrollment",
        update: jest.fn().mockResolvedValue(updatedSetting),
      };

      jest.spyOn(AdminSetting, "findByPk").mockResolvedValue(mockSettingInstance as any);

      const result = await resolver.updateAdminSetting(user, updateData);

      expect(result).toEqual(updatedSetting);
      expect(mockSettingInstance.update).toHaveBeenCalledWith(updateData, {
        transaction: mockTransaction,
      });
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(mockTransaction.rollback).not.toHaveBeenCalled();
    });

    // The admin panel sends the picked day as an instant: midnight in Brussels,
    // the evening before in UTC. The `date` column would keep the UTC day, one
    // day early, so the resolver stores the Brussels calendar date (BAD-399).
    it("stores the day the admin picked in Brussels, not the UTC day", async () => {
      const user = mockUser(true);
      const updateData = {
        id: "some-uuid",
        enabled: true,
        startDate: new Date("2027-04-30T22:00:00.000Z"), // 1 May 2027 00:00 Brussels
        endDate: new Date("2027-05-21T22:00:00.000Z"), // 22 May 2027 00:00 Brussels
      } as unknown as AdminSettingUpdateInput;
      const mockSettingInstance = {
        key: "enrollment",
        update: jest.fn().mockImplementation(async (data) => data),
      };
      jest
        .spyOn(AdminSetting, "findByPk")
        .mockResolvedValue(mockSettingInstance as unknown as AdminSetting);

      await resolver.updateAdminSetting(user, updateData);

      expect(mockSettingInstance.update).toHaveBeenCalledWith(
        { id: "some-uuid", enabled: true, startDate: "2027-05-01", endDate: "2027-05-22" },
        { transaction: mockTransaction }
      );
    });

    it("clears a date that is sent as null and keeps a date that is not sent", async () => {
      const user = mockUser(true);
      const updateData = { id: "some-uuid", endDate: null } as unknown as AdminSettingUpdateInput;
      const mockSettingInstance = {
        key: "enrollment",
        update: jest.fn().mockImplementation(async (data) => data),
      };
      jest
        .spyOn(AdminSetting, "findByPk")
        .mockResolvedValue(mockSettingInstance as unknown as AdminSetting);

      await resolver.updateAdminSetting(user, updateData);

      expect(mockSettingInstance.update).toHaveBeenCalledWith(
        { id: "some-uuid", endDate: null },
        { transaction: mockTransaction }
      );
    });

    it("should rollback on unexpected errors", async () => {
      const user = mockUser(true);
      const updateData = { id: "some-uuid", enabled: true } as any;

      const mockSettingInstance = {
        key: "enrollment",
        update: jest.fn().mockRejectedValue(new Error("DB error")),
      };

      jest.spyOn(AdminSetting, "findByPk").mockResolvedValue(mockSettingInstance as any);

      await expect(resolver.updateAdminSetting(user, updateData)).rejects.toThrow("DB error");

      expect(mockTransaction.rollback).toHaveBeenCalled();
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });
  });
});

// The Brussels calendar date of the picked day, whatever the server timezone.
alsoRunInTimezone(__filename, "UTC");
