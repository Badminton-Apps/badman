import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Test, TestingModule } from "@nestjs/testing";
import { BadRequestException } from "@nestjs/common";
import { Sequelize } from "sequelize-typescript";
import { Player, RankingSystem } from "@badman/backend-database";
import { RankingSystemService } from "@badman/backend-ranking";
import { AuditService } from "@badman/backend-database";
import { copiedSystemValues, RankingSystemResolver } from "./rankingSystem.resolver";

describe("RankingSystemResolver — invalidation hook", () => {
  let resolver: RankingSystemResolver;
  let rankingSystemService: { invalidate: jest.Mock };
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const buildUser = (allowed: boolean) =>
    ({ hasAnyPermission: jest.fn().mockResolvedValue(allowed) }) as unknown as Player;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };
    rankingSystemService = { invalidate: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RankingSystemResolver,
        {
          provide: Sequelize,
          useValue: {
            transaction: jest.fn().mockResolvedValue(mockTransaction),
          },
        },
        {
          provide: RankingSystemService,
          useValue: rankingSystemService,
        },
      ],
    }).compile();

    resolver = module.get<RankingSystemResolver>(RankingSystemResolver);
    // Deletes write an audit entry (BAD-473); its own spec covers it.
    jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("updateRankingSystem", () => {
    it("calls invalidate() after a successful commit", async () => {
      const dbSystem = {
        primary: false,
        update: jest.fn().mockResolvedValue({ id: "s1" }),
      } as unknown as RankingSystem;
      jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(dbSystem);

      await resolver.updateRankingSystem(buildUser(true), { id: "s1" } as any);

      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
      expect(rankingSystemService.invalidate).toHaveBeenCalledTimes(1);
    });

    it("does NOT call invalidate() when the transaction rolls back", async () => {
      const dbSystem = {
        primary: false,
        update: jest.fn().mockRejectedValue(new Error("db boom")),
      } as unknown as RankingSystem;
      jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(dbSystem);

      await expect(
        resolver.updateRankingSystem(buildUser(true), { id: "s1" } as any)
      ).rejects.toThrow("db boom");

      expect(mockTransaction.rollback).toHaveBeenCalledTimes(1);
      expect(rankingSystemService.invalidate).not.toHaveBeenCalled();
    });
  });

  describe("removeRankingSystem", () => {
    it("calls invalidate() after a successful commit", async () => {
      const dbSystem = {
        destroy: jest.fn().mockResolvedValue(undefined),
      } as unknown as RankingSystem;
      jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(dbSystem);

      const result = await resolver.removeRankingSystem(buildUser(true), "s1");

      expect(result).toBe(true);
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
      expect(rankingSystemService.invalidate).toHaveBeenCalledTimes(1);
    });

    it("does NOT call invalidate() when destroy throws (rollback path)", async () => {
      const dbSystem = {
        destroy: jest.fn().mockRejectedValue(new Error("fk violation")),
      } as unknown as RankingSystem;
      jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(dbSystem);

      await expect(resolver.removeRankingSystem(buildUser(true), "s1")).rejects.toThrow(
        "fk violation"
      );

      expect(mockTransaction.rollback).toHaveBeenCalledTimes(1);
      expect(rankingSystemService.invalidate).not.toHaveBeenCalled();
    });
  });

  /** Only the ranking sync writes the federation's places (BAD-405, S3-V2). */
  describe("federation system (BAD-405)", () => {
    const federation = { id: "s1", name: "BBF Rating", rankingSystem: "VISUAL" };

    it("refuses to copy places into a federation system", async () => {
      const own = { id: "s2", name: "Simulation", rankingSystem: "BVL" };
      jest
        .spyOn(RankingSystem, "findByPk")
        .mockImplementation(async (id) => (id === "s1" ? federation : own) as never);

      await expect(
        resolver.copyPlacesPoints(buildUser(true), "s2", "s1", new Date("2026-01-01"))
      ).rejects.toThrow(BadRequestException);
      expect(mockTransaction.rollback).toHaveBeenCalledTimes(1);
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });

    it("makes a copy of a federation system a system of its own (BVL)", () => {
      expect(copiedSystemValues(federation as never, "BBF Rating (V1)")).toEqual({
        id: undefined,
        name: "BBF Rating (V1)",
        rankingSystem: "BVL",
        primary: false,
      });
      expect(
        copiedSystemValues({ id: "s3", rankingSystem: "LFBB" } as never, "x").rankingSystem
      ).toBe("LFBB");
    });
  });
});

describe("RankingSystemResolver — cached reads (BAD-415, S2 B5)", () => {
  let resolver: RankingSystemResolver;
  let rankingSystemService: { getById: jest.Mock; getPrimary: jest.Mock; invalidate: jest.Mock };

  beforeEach(async () => {
    rankingSystemService = {
      getById: jest.fn().mockResolvedValue({ id: "by-id" }),
      getPrimary: jest.fn().mockResolvedValue({ id: "primary" }),
      invalidate: jest.fn(),
    };
    const module = await Test.createTestingModule({
      providers: [
        RankingSystemResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: RankingSystemService, useValue: rankingSystemService },
      ],
    }).compile();
    resolver = module.get(RankingSystemResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  it("routes reads by id and of the primary system to the cached service", async () => {
    const findByPk = jest.spyOn(RankingSystem, "findByPk");
    const findOne = jest.spyOn(RankingSystem, "findOne");

    expect(await resolver.rankingSystem("s1")).toEqual({ id: "by-id" });
    expect(await resolver.rankingSystem()).toEqual({ id: "primary" });
    expect(await resolver.primaryRankingSystem()).toEqual({ id: "primary" });
    expect(rankingSystemService.getById).toHaveBeenCalledWith("s1");
    expect(findByPk).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
  });

  it("still fails when the system does not exist", async () => {
    rankingSystemService.getById.mockResolvedValue(null);
    rankingSystemService.getPrimary.mockResolvedValue(null);

    await expect(resolver.rankingSystem("missing")).rejects.toThrow("missing");
    await expect(resolver.primaryRankingSystem()).rejects.toThrow(
      "No primary ranking system found"
    );
  });
});

describe("RankingSystemResolver — with the real cache (BAD-415, S2 B5)", () => {
  it("reads a system once, and again after a mutation invalidated the cache", async () => {
    const transaction = { commit: jest.fn(), rollback: jest.fn() };
    const module = await Test.createTestingModule({
      providers: [
        RankingSystemResolver,
        RankingSystemService,
        { provide: Sequelize, useValue: { transaction: jest.fn().mockResolvedValue(transaction) } },
      ],
    }).compile();
    const resolver = module.get(RankingSystemResolver);
    const findByPk = jest
      .spyOn(RankingSystem, "findByPk")
      .mockResolvedValue({ id: "s1", name: "before" } as never);

    await resolver.rankingSystem("s1");
    await resolver.rankingSystem("s1");
    expect(findByPk).toHaveBeenCalledTimes(1);

    findByPk.mockResolvedValue({
      id: "s1",
      name: "after",
      primary: false,
      update: jest.fn().mockResolvedValue({ id: "s1" }),
    } as never);
    const user = { hasAnyPermission: jest.fn().mockResolvedValue(true) } as unknown as Player;
    await resolver.updateRankingSystem(user, { id: "s1" } as never);

    const after = await resolver.rankingSystem("s1");
    expect(after).toMatchObject({ name: "after" });
    jest.restoreAllMocks();
  });
});

describe("RankingSystemResolver authorization (declared policies)", () => {
  it.each([
    ["createRankingSystem", ["edit:ranking"]],
    ["updateRankingSystem", ["edit:ranking"]],
    ["addRankingGroupToRankingSystem", ["edit:ranking"]],
    ["removeRankingGroupToRankingSystem", ["edit:ranking"]],
    ["copyRankingSystem", ["edit:ranking"]],
    ["copyPlacesPoints", ["edit:ranking"]],
    ["removeRankingSystem", ["edit:ranking"]],
  ] as const)("%s needs one of %j", async (method, permissions) => {
    await expect(authorizationOutcome(RankingSystemResolver, method, {})).resolves.toBe(
      "UNAUTHENTICATED"
    );
    await expect(
      authorizationOutcome(RankingSystemResolver, method, { user: testPlayer([]) })
    ).resolves.toBe("PERMISSION_DENIED");
    for (const permission of permissions) {
      await expect(
        authorizationOutcome(RankingSystemResolver, method, { user: testPlayer([permission]) })
      ).resolves.toBe("allowed");
    }
  });
});
