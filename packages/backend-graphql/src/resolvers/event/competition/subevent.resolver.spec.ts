import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Test, TestingModule } from "@nestjs/testing";
import { EventCompetition, RankingLastPlace, SubEventCompetition } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { NotFoundException } from "@nestjs/common";
import { QueryTypes } from "sequelize";
import { getQueueToken } from "@nestjs/bull";
import { CACHE_MANAGER } from "@nestjs/cache-manager";
import { Sequelize } from "sequelize-typescript";
import { SubEventCompetitionResolver } from "./subevent.resolver";
import { EventCompetitionLoaderService } from "../../../loaders";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { SyncQueue } from "@badman/backend-queue";

describe("SubEventCompetitionResolver — DataLoader field resolvers", () => {
  let resolver: SubEventCompetitionResolver;
  let eventCompetitionLoaderService: EventCompetitionLoaderService;

  const makeSubEvent = (overrides: Partial<SubEventCompetition> = {}) =>
    ({
      id: "subevent-uuid",
      eventId: "event-uuid",
      ...overrides,
    }) as unknown as SubEventCompetition;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SubEventCompetitionResolver,
        {
          provide: CACHE_MANAGER,
          useValue: { get: jest.fn().mockResolvedValue(null), set: jest.fn() },
        },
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
          provide: EventCompetitionLoaderService,
          useValue: { load: jest.fn() },
        },
      ],
    }).compile();

    resolver = module.get<SubEventCompetitionResolver>(SubEventCompetitionResolver);
    eventCompetitionLoaderService = module.get<EventCompetitionLoaderService>(
      EventCompetitionLoaderService
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe("eventCompetition field resolver", () => {
    it("calls eventCompetitionLoader.load with subEvent.eventId", async () => {
      const subEvent = makeSubEvent({ eventId: "event-uuid" });
      const fakeEvent = { id: "event-uuid" } as unknown as EventCompetition;
      jest.spyOn(eventCompetitionLoaderService, "load").mockResolvedValue(fakeEvent);

      const result = await resolver.eventCompetition(subEvent);

      expect(eventCompetitionLoaderService.load).toHaveBeenCalledWith("event-uuid");
      expect(result).toBe(fakeEvent);
    });

    it("returns null when eventId is null", async () => {
      const subEvent = makeSubEvent({ eventId: undefined });
      jest.spyOn(eventCompetitionLoaderService, "load").mockResolvedValue(null);

      const result = await resolver.eventCompetition(subEvent);

      expect(eventCompetitionLoaderService.load).toHaveBeenCalledWith(undefined);
      expect(result).toBeNull();
    });

    it("issues a single batch call for multiple subEvents sharing one eventId", async () => {
      const loadSpy = jest
        .spyOn(eventCompetitionLoaderService, "load")
        .mockResolvedValue({ id: "event-uuid" } as unknown as EventCompetition);

      const subEvents = Array.from({ length: 8 }, (_, i) =>
        makeSubEvent({ id: `subevent-${i}`, eventId: "event-uuid" })
      );

      await Promise.all(subEvents.map((s) => resolver.eventCompetition(s)));

      expect(loadSpy).toHaveBeenCalledTimes(8);
      subEvents.forEach((s) => {
        expect(loadSpy).toHaveBeenCalledWith(s.eventId);
      });
    });
  });
});

describe("SubEventCompetitionResolver — averageLevel (BAD-414, S2 C4)", () => {
  let resolver: SubEventCompetitionResolver;
  let cache: { get: jest.Mock; set: jest.Mock };
  let query: jest.Mock;
  let getPrimary: jest.Mock;

  const subEvent = (eventType: SubEventTypeEnum) =>
    ({ id: "subevent-1", eventType }) as unknown as SubEventCompetition;

  beforeEach(async () => {
    cache = { get: jest.fn().mockResolvedValue(null), set: jest.fn() };
    query = jest.fn();
    getPrimary = jest.fn().mockResolvedValue({ id: "system-1" });
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SubEventCompetitionResolver,
        { provide: CACHE_MANAGER, useValue: cache },
        { provide: getQueueToken(SyncQueue), useValue: { add: jest.fn() } },
        {
          provide: Sequelize,
          useValue: { query },
        },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: { getPrimary } },
        { provide: EventCompetitionLoaderService, useValue: { load: jest.fn() } },
      ],
    }).compile();
    resolver = module.get(SubEventCompetitionResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  it("returns the cached result without querying", async () => {
    const cached = [{ gender: "M", single: 5 }];
    cache.get.mockResolvedValue(cached);

    await expect(resolver.averageLevel(subEvent(SubEventTypeEnum.M))).resolves.toBe(cached);
    expect(query).not.toHaveBeenCalled();
  });

  it("counts games per player in one query and reads all levels in one more", async () => {
    query.mockResolvedValue([
      { playerId: "m", gender: "M", games: "3" },
      { playerId: "f", gender: "F", games: 2 },
    ]);
    const findAll = jest.spyOn(RankingLastPlace, "findAll").mockResolvedValue([
      { playerId: "m", single: 4, double: 5, mix: 6 },
      { playerId: "f", single: 8, double: 9, mix: 10 },
    ] as never);

    const result = await resolver.averageLevel(subEvent(SubEventTypeEnum.MX));

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, options] = query.mock.calls[0];
    const flat = (sql as string).replace(/\s+/g, " ");
    expect(flat).toContain('"g"."linkType" = \'competition\'');
    expect(flat).toContain('"d"."subeventId" = :subEventId');
    expect(flat).toContain(`"p"."gender" IN ('M', 'F')`);
    expect(flat).toContain(
      'JOIN event."GamePlayerMemberships" AS "gpm" ON "gpm"."gameId" = "g"."id"'
    );
    expect(flat).toContain('JOIN public."Players" AS "p" ON "p"."id" = "gpm"."playerId"');
    expect(flat).toMatch(/GROUP BY "p"\."id", "p"\."gender"/);
    expect(options).toMatchObject({
      type: QueryTypes.SELECT,
      replacements: { subEventId: "subevent-1" },
    });
    expect(findAll).toHaveBeenCalledTimes(1);
    expect(findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: { systemId: "system-1", playerId: ["m", "f"] } })
    );
    expect(result).toEqual([
      { gender: "M", single: 4, singleCount: 3, double: 5, doubleCount: 3, mix: 6, mixCount: 3 },
      { gender: "F", single: 8, singleCount: 2, double: 9, doubleCount: 2, mix: 10, mixCount: 2 },
    ]);
    expect(cache.set).toHaveBeenCalledWith(
      "subevent-competition-average-level-subevent-1",
      result,
      expect.any(Number)
    );
  });

  it("skips the ranking query when nobody played", async () => {
    query.mockResolvedValue([]);
    const findAll = jest.spyOn(RankingLastPlace, "findAll");

    const result = await resolver.averageLevel(subEvent(SubEventTypeEnum.F));

    expect(findAll).not.toHaveBeenCalled();
    expect(result).toEqual([
      { gender: "F", single: 0, singleCount: 0, double: 0, doubleCount: 0, mix: 0, mixCount: 0 },
    ]);
  });

  it("fails when there is no primary ranking system", async () => {
    getPrimary.mockResolvedValue(null);

    await expect(resolver.averageLevel(subEvent(SubEventTypeEnum.M))).rejects.toBeInstanceOf(
      NotFoundException
    );
    expect(query).not.toHaveBeenCalled();
  });
});

describe("SubEventCompetitionResolver authorization (declared policies)", () => {
  it.each([
    ["recalculateSubEventCompetitionRankingPoints", ["re-sync:points"]],
    ["recalculateStandingSubEvent", ["re-sync:points"]],
    ["updateSubEventCompetition", ["edit:competition"]],
  ] as const)("%s needs one of %j", async (method, permissions) => {
    await expect(authorizationOutcome(SubEventCompetitionResolver, method, {})).resolves.toBe(
      "UNAUTHENTICATED"
    );
    await expect(
      authorizationOutcome(SubEventCompetitionResolver, method, { user: testPlayer([]) })
    ).resolves.toBe("PERMISSION_DENIED");
    for (const permission of permissions) {
      await expect(
        authorizationOutcome(SubEventCompetitionResolver, method, {
          user: testPlayer([permission]),
        })
      ).resolves.toBe("allowed");
    }
  });
});
