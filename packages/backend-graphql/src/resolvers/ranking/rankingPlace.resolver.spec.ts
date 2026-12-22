import { Test, TestingModule } from "@nestjs/testing";
import { NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Sequelize } from "sequelize-typescript";
import { AuditService, Player, RankingPlace, RankingSystem } from "@badman/backend-database";
import { RankingSystemService } from "@badman/backend-ranking";
import { RankingPlaceResolver } from "./rankingPlace.resolver";

describe("RankingPlaceResolver — cache integration", () => {
  let resolver: RankingPlaceResolver;
  let rankingSystemService: { getById: jest.Mock };

  beforeEach(async () => {
    jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
    rankingSystemService = { getById: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RankingPlaceResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn() },
        },
        {
          provide: RankingSystemService,
          useValue: rankingSystemService,
        },
      ],
    }).compile();

    resolver = module.get<RankingPlaceResolver>(RankingPlaceResolver);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("rankingPlace(id) query", () => {
    it("does NOT call getById when single/double/mix are all set", async () => {
      const place = {
        id: "p1",
        systemId: "s1",
        single: 5,
        double: 5,
        mix: 5,
      } as unknown as RankingPlace;
      jest.spyOn(RankingPlace, "findByPk").mockResolvedValue(place);

      const result = await resolver.rankingPlace("p1");

      expect(result).toBe(place);
      expect(rankingSystemService.getById).not.toHaveBeenCalled();
    });

    it("calls getById exactly once with the systemId when any level is null", async () => {
      const place = {
        id: "p1",
        systemId: "s1",
        single: null,
        double: 5,
        mix: 5,
      } as unknown as RankingPlace;
      jest.spyOn(RankingPlace, "findByPk").mockResolvedValue(place);
      rankingSystemService.getById.mockResolvedValue({
        id: "s1",
        amountOfLevels: 12,
        maxDiffLevels: 2,
      });

      await resolver.rankingPlace("p1");

      expect(rankingSystemService.getById).toHaveBeenCalledTimes(1);
      expect(rankingSystemService.getById).toHaveBeenCalledWith("s1");
    });

    it("throws NotFoundException when getById returns null", async () => {
      const place = {
        id: "p1",
        systemId: "s1",
        single: null,
        double: 5,
        mix: 5,
      } as unknown as RankingPlace;
      jest.spyOn(RankingPlace, "findByPk").mockResolvedValue(place);
      rankingSystemService.getById.mockResolvedValue(null);

      await expect(resolver.rankingPlace("p1")).rejects.toThrow(NotFoundException);
    });
  });

  describe("rankingSystem ResolveField", () => {
    it("calls getById with the parent's systemId and returns its value", async () => {
      const place = { systemId: "s1" } as unknown as RankingPlace;
      const system = { id: "s1" } as unknown as RankingSystem;
      rankingSystemService.getById.mockResolvedValue(system);

      const result = await resolver.rankingSystem(place);

      expect(result).toBe(system);
      expect(rankingSystemService.getById).toHaveBeenCalledWith("s1");
    });

    it("returns null when the service returns null (preserved by contract)", async () => {
      const place = { systemId: "s1" } as unknown as RankingPlace;
      rankingSystemService.getById.mockResolvedValue(null);

      const result = await resolver.rankingSystem(place);

      expect(result).toBeNull();
    });
  });

  /**
   * Only the ranking administrator corrects rankings (BAD-405, S3-V4): the
   * mutations need `edit:ranking`, editing the player is not enough.
   */
  describe("ranking place mutations need edit:ranking (BAD-405)", () => {
    const userWith = (granted: string[]) =>
      ({
        hasAnyPermission: jest.fn(async (perms: string[]) =>
          perms.some((p) => granted.includes(p))
        ),
      }) as unknown as Player;
    const place = { id: "place-1", playerId: "player-1", systemId: "system-1" };

    beforeEach(() => {
      jest.spyOn(RankingPlace, "findByPk").mockResolvedValue(place as unknown as RankingPlace);
    });

    it.each([
      ["edit-any:player", ["edit-any:player"]],
      ["player-1_edit:player", ["player-1_edit:player"]],
      ["no permissions", []],
    ])("refuses a user with %s", async (_label: string, granted: string[]) => {
      const user = userWith(granted);
      await expect(
        resolver.updateRankingPlace(user, {
          id: "place-1",
          playerId: "player-1",
          single: 8,
        } as never)
      ).rejects.toThrow(UnauthorizedException);
      await expect(
        resolver.newRankingPlace(user, { playerId: "player-1", single: 8 } as never)
      ).rejects.toThrow(UnauthorizedException);
      await expect(resolver.removeRankingPlace(user, "place-1")).rejects.toThrow(
        UnauthorizedException
      );
      expect(user.hasAnyPermission).toHaveBeenCalledWith(["edit:ranking"]);
    });

    it("refuses before looking the place up", async () => {
      const findByPk = jest.spyOn(RankingPlace, "findByPk");
      await expect(resolver.removeRankingPlace(userWith([]), "missing")).rejects.toThrow(
        UnauthorizedException
      );
      expect(findByPk).not.toHaveBeenCalled();
    });

    it("lets a ranking administrator update and add a place", async () => {
      const update = jest.fn();
      jest
        .spyOn(RankingPlace, "findByPk")
        .mockResolvedValue({ ...place, update } as unknown as RankingPlace);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "player-1" } as unknown as Player);
      const create = jest
        .spyOn(RankingPlace, "create")
        .mockResolvedValue({ id: "place-2" } as unknown as RankingPlace);
      const transaction = { commit: jest.fn(), rollback: jest.fn() };
      (
        resolver as unknown as { _sequelize: { transaction: jest.Mock } }
      )._sequelize.transaction.mockResolvedValue(transaction);
      const admin = userWith(["edit:ranking"]);

      await resolver.updateRankingPlace(admin, { id: "place-1", single: 8 } as never);
      await resolver.newRankingPlace(admin, { playerId: "player-1", single: 8 } as never);

      expect(update).toHaveBeenCalledWith({ id: "place-1", single: 8 }, expect.anything());
      expect(create).toHaveBeenCalled();
      expect(transaction.commit).toHaveBeenCalledTimes(2);
    });

    it("lets a ranking administrator remove a place", async () => {
      const destroy = jest.fn();
      jest
        .spyOn(RankingPlace, "findByPk")
        .mockResolvedValue({ ...place, destroy } as unknown as RankingPlace);
      const transaction = { commit: jest.fn(), rollback: jest.fn() };
      (
        resolver as unknown as { _sequelize: { transaction: jest.Mock } }
      )._sequelize.transaction.mockResolvedValue(transaction);

      await expect(
        resolver.removeRankingPlace(userWith(["edit:ranking"]), "place-1")
      ).resolves.toBe(true);
      expect(destroy).toHaveBeenCalled();
      expect(transaction.commit).toHaveBeenCalled();
    });
  });
});
