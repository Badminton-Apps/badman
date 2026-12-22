import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Test, TestingModule } from "@nestjs/testing";
import {
  DrawCompetition,
  DrawCompetitionUpdateInput,
  Player,
  SubEventCompetition,
} from "@badman/backend-database";
import { getQueueToken } from "@nestjs/bull";
import { Sequelize } from "sequelize-typescript";
import { DrawCompetitionResolver } from "./draw.resolver";
import { SubEventCompetitionLoaderService } from "../../../loaders";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { SyncQueue } from "@badman/backend-queue";

describe("DrawCompetitionResolver — DataLoader field resolvers", () => {
  let resolver: DrawCompetitionResolver;
  let subEventLoaderService: SubEventCompetitionLoaderService;

  const makeDraw = (overrides: Partial<DrawCompetition> = {}) =>
    ({
      id: "draw-uuid",
      subeventId: "subevent-uuid",
      ...overrides,
    }) as unknown as DrawCompetition;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DrawCompetitionResolver,
        {
          provide: getQueueToken(SyncQueue),
          useValue: { add: jest.fn() },
        },
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn() },
        },
        {
          provide: PointsService,
          useValue: {},
        },
        {
          provide: RankingSystemService,
          useValue: {},
        },
        {
          provide: SubEventCompetitionLoaderService,
          useValue: { load: jest.fn() },
        },
      ],
    }).compile();

    resolver = module.get<DrawCompetitionResolver>(DrawCompetitionResolver);
    subEventLoaderService = module.get<SubEventCompetitionLoaderService>(
      SubEventCompetitionLoaderService
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe("subEventCompetition field resolver", () => {
    it("calls subEventLoader.load with draw.subeventId", async () => {
      const draw = makeDraw({ subeventId: "subevent-uuid" });
      const fakeSubEvent = { id: "subevent-uuid" } as unknown as SubEventCompetition;
      jest.spyOn(subEventLoaderService, "load").mockResolvedValue(fakeSubEvent);

      const result = await resolver.subEventCompetition(draw);

      expect(subEventLoaderService.load).toHaveBeenCalledWith("subevent-uuid");
      expect(result).toBe(fakeSubEvent);
    });

    it("returns null when subeventId is null", async () => {
      const draw = makeDraw({ subeventId: undefined });
      jest.spyOn(subEventLoaderService, "load").mockResolvedValue(null);

      const result = await resolver.subEventCompetition(draw);

      expect(subEventLoaderService.load).toHaveBeenCalledWith(undefined);
      expect(result).toBeNull();
    });

    it("issues a loader call per draw when resolving multiple draws", async () => {
      const loadSpy = jest
        .spyOn(subEventLoaderService, "load")
        .mockResolvedValue({ id: "subevent-uuid" } as unknown as SubEventCompetition);

      const draws = Array.from({ length: 8 }, (_, i) =>
        makeDraw({ id: `draw-${i}`, subeventId: "subevent-uuid" })
      );

      await Promise.all(draws.map((d) => resolver.subEventCompetition(d)));

      expect(loadSpy).toHaveBeenCalledTimes(8);
      draws.forEach((d) => {
        expect(loadSpy).toHaveBeenCalledWith(d.subeventId);
      });
    });
  });
});

/**
 * Changing the number of risers or fallers of a draw marks the standings
 * again (C320 art. 31; BAD-403). The commission sets the numbers per series
 * (Badminton Vlaanderen, S2-V11).
 */
describe("DrawCompetitionResolver — updateDrawCompetition risers and fallers", () => {
  let resolver: DrawCompetitionResolver;
  const transaction = { commit: jest.fn(), rollback: jest.fn() };
  const user = { hasAnyPermission: jest.fn().mockResolvedValue(true) } as unknown as Player;

  type FakeStanding = { position: number; riser: boolean; faller: boolean };
  const setup = (stored: { risers: number; fallers: number }, size: number) => {
    const standings = Array.from({ length: size }, (_, i) => ({
      position: i + 1,
      riser: false,
      faller: false,
      changed: jest.fn(),
      save: jest.fn(),
    }));
    const draw = {
      ...stored,
      getEventEntries: jest
        .fn()
        .mockResolvedValue(
          [...standings]
            .reverse()
            .map((s) => ({ id: `e${s.position}`, getStanding: async () => s }))
        ),
      update: jest.fn().mockImplementation(async (data) => ({ ...stored, ...data })),
    };
    jest.spyOn(DrawCompetition, "findByPk").mockResolvedValue(draw as unknown as DrawCompetition);
    return standings as FakeStanding[];
  };
  const flags = (standings: FakeStanding[]) =>
    standings.map((s) => (s.riser ? "R" : s.faller ? "F" : "-")).join("");

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DrawCompetitionResolver,
        { provide: getQueueToken(SyncQueue), useValue: { add: jest.fn() } },
        { provide: Sequelize, useValue: { transaction: jest.fn().mockResolvedValue(transaction) } },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: {} },
        { provide: SubEventCompetitionLoaderService, useValue: { load: jest.fn() } },
      ],
    }).compile();
    resolver = module.get(DrawCompetitionResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  it("marks the first teams as risers and the last as fallers", async () => {
    const standings = setup({ risers: 1, fallers: 1 }, 6);
    await resolver.updateDrawCompetition(user, {
      id: "draw-1",
      risers: 2,
      fallers: 1,
    } as DrawCompetitionUpdateInput);
    expect(flags(standings)).toBe("RR---F");
    expect(transaction.commit).toHaveBeenCalled();
  });

  it("keeps the stored number of risers when only the fallers change", async () => {
    const standings = setup({ risers: 1, fallers: 1 }, 6);
    await resolver.updateDrawCompetition(user, {
      id: "draw-1",
      fallers: 2,
    } as DrawCompetitionUpdateInput);
    expect(flags(standings)).toBe("R---FF");
  });

  it("keeps the stored numbers for a null in the update", async () => {
    const standings = setup({ risers: 1, fallers: 1 }, 4);
    const result = await resolver.updateDrawCompetition(user, {
      id: "draw-1",
      risers: null,
      fallers: 0,
    } as unknown as DrawCompetitionUpdateInput);
    expect(flags(standings)).toBe("R---");
    expect(result).toMatchObject({ risers: 1, fallers: 0 });
  });

  it("never marks a team as both riser and faller", async () => {
    const standings = setup({ risers: 1, fallers: 1 }, 2);
    await resolver.updateDrawCompetition(user, {
      id: "draw-1",
      risers: 1,
      fallers: 2,
    } as DrawCompetitionUpdateInput);
    expect(flags(standings)).toBe("RF");
  });
});

describe("DrawCompetitionResolver authorization (declared policies)", () => {
  it.each([
    ["updateDrawCompetition", ["edit:competition"]],
    ["recalculateDrawCompetitionRankingPoints", ["re-sync:points"]],
    ["recalculateStandingDraw", ["re-sync:points"]],
  ] as const)("%s needs one of %j", async (method, permissions) => {
    await expect(authorizationOutcome(DrawCompetitionResolver, method, {})).resolves.toBe(
      "UNAUTHENTICATED"
    );
    await expect(
      authorizationOutcome(DrawCompetitionResolver, method, { user: testPlayer([]) })
    ).resolves.toBe("PERMISSION_DENIED");
    for (const permission of permissions) {
      await expect(
        authorizationOutcome(DrawCompetitionResolver, method, { user: testPlayer([permission]) })
      ).resolves.toBe("allowed");
    }
  });
});
