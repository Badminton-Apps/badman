import { Op } from "sequelize";
import { enrollmentSeason, LoggingAction } from "@badman/utils";
import { Test, TestingModule } from "@nestjs/testing";
import { authorizationOutcome, testPlayer, expectRequiresAny } from "@badman/backend-authorization";
import { NotFoundException } from "@nestjs/common";
import {
  Assembly,
  AuditService,
  EncounterCompetition,
  Player,
  RankingLastPlace,
  RankingPlace,
  RankingSystem,
  Setting,
  Team,
  TeamPlayerMembership,
} from "@badman/backend-database";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { Sequelize } from "sequelize-typescript";
import { ListArgs } from "../../utils";
import { PlayersResolver, PlayerTeamResolver } from "./player.resolver";
import { PlayerAssociationService } from "./player-association.service";
import { PlayerTeamsLoaderService } from "../../loaders";

type SystemServiceMock = { getPrimary: jest.Mock; getById: jest.Mock };
type PlayerAssociationMock = { getPrimaryRankingLastPlaces: jest.Mock };

const ADMIN = { id: "admin-1" } as Player;

const systemFixture = (id: string): RankingSystem =>
  ({ id, amountOfLevels: 12, maxDiffLevels: 2 }) as unknown as RankingSystem;

const PRIMARY = systemFixture("primary-1");
const SYS_A = systemFixture("sys-a");
const SYS_B = systemFixture("sys-b");

describe("PlayersResolver — RankingSystemService integration", () => {
  let resolver: PlayersResolver;
  let rankingSystemService: SystemServiceMock;
  let playerAssociations: PlayerAssociationMock;

  beforeEach(async () => {
    rankingSystemService = {
      getPrimary: jest.fn().mockResolvedValue(PRIMARY),
      getById: jest.fn(async (id: string) =>
        id === SYS_A.id ? SYS_A : id === SYS_B.id ? SYS_B : null
      ),
    };
    playerAssociations = {
      getPrimaryRankingLastPlaces: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlayersResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: rankingSystemService },
        { provide: PlayerAssociationService, useValue: playerAssociations },
        {
          provide: PlayerTeamsLoaderService,
          useValue: { teams: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    resolver = module.get<PlayersResolver>(PlayersResolver);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("rankingPlaces: batches RankingSystem lookups by unique systemId", async () => {
    const places = [
      { systemId: SYS_A.id },
      { systemId: SYS_A.id },
      { systemId: SYS_B.id },
    ] as RankingPlace[];
    const player = {
      getRankingPlaces: jest.fn().mockResolvedValue(places),
    } as unknown as Player;

    const result = await resolver.rankingPlaces(player, {} as ListArgs);

    expect(result).toHaveLength(3);
    // 2 unique system ids, regardless of place count
    expect(rankingSystemService.getById).toHaveBeenCalledTimes(2);
    expect(rankingSystemService.getById).toHaveBeenCalledWith(SYS_A.id);
    expect(rankingSystemService.getById).toHaveBeenCalledWith(SYS_B.id);
    expect(rankingSystemService.getPrimary).not.toHaveBeenCalled();
  });

  it("rankingLastPlaces: delegates to PlayerAssociationService loader and batches systems by id", async () => {
    const places = [{ systemId: SYS_A.id }, { systemId: SYS_A.id }] as RankingLastPlace[];
    playerAssociations.getPrimaryRankingLastPlaces.mockResolvedValue(places);
    const player = { id: "p1" } as Player;

    const result = await resolver.rankingLastPlaces(player, {} as ListArgs);

    expect(result).toHaveLength(2);
    expect(playerAssociations.getPrimaryRankingLastPlaces).toHaveBeenCalledTimes(1);
    expect(playerAssociations.getPrimaryRankingLastPlaces).toHaveBeenCalledWith(player);
    expect(rankingSystemService.getById).toHaveBeenCalledTimes(1);
    expect(rankingSystemService.getById).toHaveBeenCalledWith(SYS_A.id);
  });

  it("rankingPlaces: throws NotFoundException when system not in cache", async () => {
    const places = [{ systemId: "missing" }] as RankingPlace[];
    const player = {
      getRankingPlaces: jest.fn().mockResolvedValue(places),
    } as unknown as Player;

    await expect(resolver.rankingPlaces(player, {} as ListArgs)).rejects.toThrow(NotFoundException);
  });

  it("players: clamps limit to default page size of 25 when no take supplied", async () => {
    const findAndCountAll = jest
      .spyOn(Player, "findAndCountAll")
      .mockResolvedValue({ count: 0, rows: [] } as unknown as ReturnType<
        typeof Player.findAndCountAll
      > extends Promise<infer R>
        ? R
        : never);

    await resolver.players({} as ListArgs);

    expect(findAndCountAll).toHaveBeenCalledTimes(1);
    expect(findAndCountAll.mock.calls[0][0]?.limit).toBe(25);
  });

  it("players: clamps limit to hard max of 200 when take exceeds it", async () => {
    const findAndCountAll = jest
      .spyOn(Player, "findAndCountAll")
      .mockResolvedValue({ count: 0, rows: [] } as unknown as ReturnType<
        typeof Player.findAndCountAll
      > extends Promise<infer R>
        ? R
        : never);

    await resolver.players({ take: 400 } as ListArgs);

    expect(findAndCountAll).toHaveBeenCalledTimes(1);
    expect(findAndCountAll.mock.calls[0][0]?.limit).toBe(200);
  });

  it("players: refuses a page above the list maximum (BAD-470)", async () => {
    const findAndCountAll = jest.spyOn(Player, "findAndCountAll");

    await expect(resolver.players({ take: 5000 } as ListArgs)).rejects.toMatchObject({
      extensions: { code: "BAD_USER_INPUT", field: "take" },
    });
    expect(findAndCountAll).not.toHaveBeenCalled();
  });

  it("players: honours a client-supplied take within the allowed window", async () => {
    const findAndCountAll = jest
      .spyOn(Player, "findAndCountAll")
      .mockResolvedValue({ count: 0, rows: [] } as unknown as ReturnType<
        typeof Player.findAndCountAll
      > extends Promise<infer R>
        ? R
        : never);

    await resolver.players({ take: 50 } as ListArgs);

    expect(findAndCountAll).toHaveBeenCalledTimes(1);
    expect(findAndCountAll.mock.calls[0][0]?.limit).toBe(50);
  });

  // Characterization (BAD-409): without a season argument, teams defaults to
  // the current season, which switches on 1 May.
  describe("teams: default season", () => {
    afterEach(() => jest.useRealTimers());

    it.each([
      ["30 April 2027", 2026, "2027-04-30T12:00:00.000Z"],
      ["1 May 2027", 2027, "2027-05-01T12:00:00.000Z"],
    ])("on %s it uses season %s", async (_label, season, now) => {
      jest.useFakeTimers({ doNotFake: ["nextTick"] }).setSystemTime(new Date(now));
      const getTeams = jest.fn().mockResolvedValue([]);

      await resolver.teams({ getTeams } as unknown as Player, {} as ListArgs);

      expect(getTeams.mock.calls[0][0].where).toEqual({ season });
    });

    it("keeps an explicit season", async () => {
      const getTeams = jest.fn().mockResolvedValue([]);

      await resolver.teams({ getTeams } as unknown as Player, {} as ListArgs, 2020);

      expect(getTeams.mock.calls[0][0].where).toEqual({ season: 2020 });
    });
  });
});

describe("PlayersResolver — setting ResolveField", () => {
  let resolver: PlayersResolver;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlayersResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: PointsService, useValue: {} },
        {
          provide: RankingSystemService,
          useValue: { getPrimary: jest.fn(), getById: jest.fn() },
        },
        {
          provide: PlayerAssociationService,
          useValue: { getPrimaryRankingLastPlaces: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: PlayerTeamsLoaderService,
          useValue: { teams: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    resolver = module.get<PlayersResolver>(PlayersResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  it("returns existing settings when the player already has a settings row", async () => {
    const existing = { id: "settings-1", playerId: "player-1" } as unknown as Setting;
    const player = {
      id: "player-1",
      sub: "auth0|abc123",
      getSetting: jest.fn().mockResolvedValue(existing),
    } as unknown as Player;

    const result = await resolver.setting(player);

    expect(result).toBe(existing);
    expect(player.getSetting).toHaveBeenCalledTimes(1);
  });

  it("returns the default settings without saving them when a player with a login has none", async () => {
    // A logged-in player without a settings row still gets the defaults (the frontend
    // needs them); reading must not write, the row is created on the first update.
    const defaults = { id: "settings-new", playerId: "player-1" } as unknown as Setting;
    const player = {
      id: "player-1",
      sub: "auth0|test-claimed-player",
      getSetting: jest.fn().mockResolvedValue(null),
    } as unknown as Player;

    const build = jest.spyOn(Setting, "build").mockReturnValue(defaults as never);
    const create = jest.spyOn(Setting, "create");

    const result = await resolver.setting(player);

    expect(build).toHaveBeenCalledWith({ playerId: "player-1" });
    expect(create).not.toHaveBeenCalled();
    expect(result).toBe(defaults);
  });

  it("returns null for federation-imported players without a sub (no settings created)", async () => {
    // 93k federation players — no login, no settings row should be created
    const player = {
      id: "player-federation",
      sub: undefined,
      getSetting: jest.fn().mockResolvedValue(null),
    } as unknown as Player;

    const create = jest.spyOn(Setting, "create");
    const build = jest.spyOn(Setting, "build");

    const result = await resolver.setting(player);

    expect(result).toBeNull();
    expect(create).not.toHaveBeenCalled();
    expect(build).not.toHaveBeenCalled();
  });
});

describe("PlayerTeamResolver — RankingSystemService integration", () => {
  let resolver: PlayerTeamResolver;
  let rankingSystemService: SystemServiceMock;
  let playerAssociations: PlayerAssociationMock;

  beforeEach(async () => {
    rankingSystemService = {
      getPrimary: jest.fn().mockResolvedValue(PRIMARY),
      getById: jest.fn(async (id: string) => (id === SYS_A.id ? SYS_A : null)),
    };
    playerAssociations = {
      getPrimaryRankingLastPlaces: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlayerTeamResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: rankingSystemService },
        { provide: PlayerAssociationService, useValue: playerAssociations },
        {
          provide: PlayerTeamsLoaderService,
          useValue: { teams: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    resolver = module.get<PlayerTeamResolver>(PlayerTeamResolver);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("override rankingLastPlaces: uses cached primary, batches systems by id", async () => {
    jest
      .spyOn(RankingLastPlace, "findAll")
      .mockResolvedValue([{ systemId: SYS_A.id }, { systemId: SYS_A.id }] as RankingLastPlace[]);

    const result = await resolver.rankingLastPlaces({ id: "p1" } as Player, {} as ListArgs);

    expect(result).toHaveLength(2);
    expect(rankingSystemService.getPrimary).toHaveBeenCalledTimes(1);
    expect(rankingSystemService.getById).toHaveBeenCalledTimes(1);
    expect(rankingSystemService.getById).toHaveBeenCalledWith(SYS_A.id);
  });

  it("override rankingPlaces: batches systems by unique id", async () => {
    jest
      .spyOn(RankingPlace, "findAll")
      .mockResolvedValue([{ systemId: SYS_A.id }] as RankingPlace[]);

    const result = await resolver.rankingPlaces({ id: "p1" } as Player, {} as ListArgs);

    expect(result).toHaveLength(1);
    expect(rankingSystemService.getById).toHaveBeenCalledTimes(1);
    expect(rankingSystemService.getById).toHaveBeenCalledWith(SYS_A.id);
  });
});

describe("PlayersResolver — createPlayer", () => {
  let resolver: PlayersResolver;
  let transaction: { commit: jest.Mock; rollback: jest.Mock };
  let findOrCreate: jest.SpyInstance;

  const data = {
    firstName: "Stiene",
    lastName: "Wauters",
    memberId: "50560484",
    gender: "F",
  } as const;

  beforeEach(async () => {
    transaction = { commit: jest.fn(), rollback: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlayersResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn().mockResolvedValue(transaction) } },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: {} },
        { provide: PlayerAssociationService, useValue: {} },
        {
          provide: PlayerTeamsLoaderService,
          useValue: { teams: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    resolver = module.get<PlayersResolver>(PlayersResolver);

    jest.spyOn(RankingSystem, "findOne").mockResolvedValue(PRIMARY);
    jest
      .spyOn(Player, "create")
      .mockImplementation(async (values) => ({ id: "player-1", ...(values as object) }) as never);
    findOrCreate = jest
      .spyOn(RankingLastPlace, "findOrCreate")
      .mockResolvedValue([{}, true] as never);
    // No deleted player has the member id (BAD-475).
    jest.spyOn(Player, "findOne").mockResolvedValue(null);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const lastPlaceDefaults = () => findOrCreate.mock.calls[0][0].defaults;

  it("needs the global add:player claim", async () => {
    const args = { data };
    await expect(
      authorizationOutcome(PlayersResolver, "createPlayer", { args, user: testPlayer([]) })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(PlayersResolver, "createPlayer", {
        args,
        user: testPlayer(["club-1_add:player"]),
      })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(PlayersResolver, "createPlayer", {
        args,
        user: testPlayer(["add:player"]),
      })
    ).resolves.toBe("allowed");
  });

  it("refuses the member id of a deleted player, so it is restored instead (BAD-475)", async () => {
    (Player.findOne as jest.Mock).mockResolvedValue({ id: "deleted-1" });

    await expect(resolver.createPlayer(data)).rejects.toMatchObject({
      extensions: {
        code: "DELETED_RECORD_EXISTS",
        entity: "Player",
        id: "deleted-1",
        field: "memberId",
      },
    });
    expect((Player.findOne as jest.Mock).mock.calls[0][0]).toMatchObject({ paranoid: false });
    expect(Player.create).not.toHaveBeenCalled();
    expect(transaction.rollback).toHaveBeenCalled();
  });

  it("refuses a login on a new player (BAD-469)", async () => {
    await expect(resolver.createPlayer({ ...data, sub: "auth0|someone" })).rejects.toMatchObject({
      extensions: { code: "BAD_USER_INPUT", field: "sub" },
    });
    expect(Player.create).not.toHaveBeenCalled();
  });

  it.each(["N/A", "", null])("ignores the placeholder login %p (BAD-469)", async (sub) => {
    await resolver.createPlayer({ ...data, sub: sub as string });
    expect((Player.create as jest.Mock).mock.calls[0][0]).not.toHaveProperty("sub");
  });

  it("defaults single/double/mix to the lowest level when no levels are given", async () => {
    await resolver.createPlayer(data);

    expect(lastPlaceDefaults()).toMatchObject({
      playerId: "player-1",
      systemId: PRIMARY.id,
      single: 12,
      double: 12,
      mix: 12,
      gender: "F",
    });
    expect(transaction.commit).toHaveBeenCalled();
  });

  it("uses the given levels and gives a missing one the best plus two (BAD-408)", async () => {
    await resolver.createPlayer(data, { single: 7, mix: 9 });

    expect(lastPlaceDefaults()).toMatchObject({ single: 7, double: 9, mix: 9 });
  });

  it("asks the primary system for its maximum difference and uses it (BAD-408)", async () => {
    const findOne = jest
      .spyOn(RankingSystem, "findOne")
      .mockResolvedValue({ ...PRIMARY, maxDiffLevels: 3 } as unknown as RankingSystem);
    await resolver.createPlayer(data, { single: 4, double: 12, mix: 12 });

    expect(findOne).toHaveBeenCalledWith(
      expect.objectContaining({ attributes: expect.arrayContaining(["maxDiffLevels"]) })
    );
    expect(lastPlaceDefaults()).toMatchObject({ single: 4, double: 7, mix: 7 });
  });

  it("keeps the levels at most two apart (C700 art. 712, BAD-408)", async () => {
    await resolver.createPlayer(data, { single: 4, double: 12, mix: 7 });

    expect(lastPlaceDefaults()).toMatchObject({ single: 4, double: 6, mix: 6 });
  });

  it.each([0, 13, 7.5])("rejects level %p with BAD_USER_INPUT before writing", async (level) => {
    await expect(resolver.createPlayer(data, { double: level })).rejects.toMatchObject({
      extensions: { code: "BAD_USER_INPUT", field: "double" },
    });
    expect(Player.create).not.toHaveBeenCalled();
  });

  it("rolls back when the ranking write fails", async () => {
    findOrCreate.mockRejectedValue(new Error("db down"));

    await expect(resolver.createPlayer(data)).rejects.toThrow("db down");
    expect(transaction.rollback).toHaveBeenCalled();
    expect(transaction.commit).not.toHaveBeenCalled();
  });
});

describe("PlayersResolver — teams (BAD-415, S2 B2)", () => {
  let resolver: PlayersResolver;
  let loader: { teams: jest.Mock };
  const player = {
    id: "p1",
    getTeams: jest.fn().mockResolvedValue([{ id: "per-player" }]),
  } as unknown as Player;

  beforeEach(async () => {
    loader = { teams: jest.fn().mockResolvedValue([{ id: "batched" }]) };
    const module = await Test.createTestingModule({
      providers: [
        PlayersResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: {} },
        { provide: PlayerAssociationService, useValue: {} },
        { provide: PlayerTeamsLoaderService, useValue: loader },
      ],
    }).compile();
    resolver = module.get(PlayersResolver);
    (player.getTeams as jest.Mock).mockClear();
  });

  it("batches a plain filter, keeping the season it asked for", async () => {
    expect(await resolver.teams(player, { where: { season: 2025 } } as never)).toEqual([
      { id: "batched" },
    ]);
    expect(loader.teams).toHaveBeenCalledWith("p1", { season: 2025 });
    expect(player.getTeams).not.toHaveBeenCalled();
  });

  it("batches with the enrollment season when the client sends no filter", async () => {
    await resolver.teams(player, {} as never);

    expect(loader.teams).toHaveBeenCalledWith("p1", { season: enrollmentSeason() });
  });

  it("keeps the per-player query for operators or paging", async () => {
    jest.spyOn(Team, "findAll").mockResolvedValue([]);
    await resolver.teams(player, { where: { season: { $gte: 2024 } } } as never);
    await resolver.teams(player, { where: { season: 2025 }, take: 1 } as never);

    expect(loader.teams).not.toHaveBeenCalled();
    expect(player.getTeams).toHaveBeenCalledTimes(2);
  });

  describe("captained teams on the per-player query (BAD-497, F4)", () => {
    afterEach(() => jest.restoreAllMocks());

    it("adds the teams the player captains, once, without a membership", async () => {
      const findAll = jest
        .spyOn(Team, "findAll")
        .mockResolvedValue([{ id: "per-player" }, { id: "captained" }] as Team[]);

      const teams = await resolver.teams(player, {
        where: { season: { $gte: 2024 } },
        order: [{ field: "name", direction: "ASC" }],
      } as never);

      expect(findAll).toHaveBeenCalledWith({
        where: { [Op.and]: [{ season: { [Op.gte]: 2024 } }, { captainId: "p1" }] },
      });
      expect((teams as Team[]).map((t) => t.id)).toEqual(["per-player", "captained"]);
    });

    it("leaves captained teams out of a paged query", async () => {
      const findAll = jest.spyOn(Team, "findAll");

      await resolver.teams(player, { where: { season: 2025 }, take: 1 } as never);

      expect(findAll).not.toHaveBeenCalled();
    });

    it("leaves them out when the filter is on the membership", async () => {
      const findAll = jest.spyOn(Team, "findAll");

      await resolver.teams(player, {
        where: { "$TeamPlayerMembership.membershipType$": "REGULAR" },
      } as never);

      expect(findAll).not.toHaveBeenCalled();
    });
  });
});

describe("PlayersResolver — rankingPlaces (BAD-415, S2 T024a)", () => {
  let resolver: PlayersResolver;
  const place = (id: string) => ({ id, systemId: "s1", single: 5, double: 6, mix: 7 });
  const player = {
    id: "p1",
    getRankingPlaces: jest.fn().mockResolvedValue([place("per-player")]),
  } as unknown as Player;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        PlayersResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: PointsService, useValue: {} },
        {
          provide: RankingSystemService,
          useValue: {
            getById: jest
              .fn()
              .mockResolvedValue({ id: "s1", amountOfLevels: 12, maxDiffLevels: 2 }),
          },
        },
        { provide: PlayerAssociationService, useValue: {} },
        { provide: PlayerTeamsLoaderService, useValue: { teams: jest.fn() } },
      ],
    }).compile();
    resolver = module.get(PlayersResolver);
    (player.getRankingPlaces as jest.Mock).mockClear();
  });

  it("sorts newest first when the client sends no order (it used to be overridden)", async () => {
    await resolver.rankingPlaces(player, { where: { systemId: "s1" }, take: 1 } as never);

    expect(player.getRankingPlaces).toHaveBeenCalledWith(
      expect.objectContaining({
        order: [
          ["rankingDate", "DESC"],
          ["id", "DESC"],
        ],
      })
    );
  });

  it("treats an explicit empty order like no order", async () => {
    await resolver.rankingPlaces(player, { order: [], take: 1 } as never);

    expect(player.getRankingPlaces).toHaveBeenCalledWith(
      expect.objectContaining({
        order: [
          ["rankingDate", "DESC"],
          ["id", "DESC"],
        ],
      })
    );
  });

  it("keeps the client's own order", async () => {
    await resolver.rankingPlaces(player, {
      order: [{ field: "rankingDate", direction: "ASC" }],
      take: 1,
    } as never);

    expect(player.getRankingPlaces).toHaveBeenCalledWith(
      expect.objectContaining({ order: [["rankingDate", "ASC"]], limit: 1 })
    );
  });
});

describe("PlayersResolver — declared authorization (BAD-468)", () => {
  afterEach(() => jest.restoreAllMocks());

  it("updateSetting: only the player themselves or an edit-any:player holder", async () => {
    const args = { settings: { playerId: "player-1" } };

    await expect(authorizationOutcome(PlayersResolver, "updateSetting", { args })).resolves.toBe(
      "UNAUTHENTICATED"
    );
    await expect(
      authorizationOutcome(PlayersResolver, "updateSetting", {
        args,
        user: testPlayer([], "someone-else"),
      })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(PlayersResolver, "updateSetting", {
        args,
        user: testPlayer([], "player-1"),
      })
    ).resolves.toBe("allowed");
    await expect(
      authorizationOutcome(PlayersResolver, "updateSetting", {
        args,
        user: testPlayer(["edit-any:player"], "admin"),
      })
    ).resolves.toBe("allowed");
  });

  it("updateSetting writes the player's own setting, whatever id the input carries", async () => {
    const commit = jest.fn();
    const transaction = { commit, rollback: jest.fn() };
    const resolver = new PlayersResolver(
      { transaction: jest.fn().mockResolvedValue(transaction) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const setting = { id: "own-setting", update: jest.fn() };
    jest.spyOn(Player, "findByPk").mockResolvedValue({
      id: "player-1",
      getSetting: jest.fn().mockResolvedValue(setting),
    } as unknown as Player);

    await resolver.updateSetting({
      id: "someone-elses-setting",
      playerId: "player-1",
      language: "en",
    } as never);

    expect(setting.update).toHaveBeenCalledWith({ language: "en" }, { transaction });
    expect(commit).toHaveBeenCalled();
  });

  it("addPushSubScription: any logged-in player, for their own settings", async () => {
    await expect(authorizationOutcome(PlayersResolver, "addPushSubScription", {})).resolves.toBe(
      "UNAUTHENTICATED"
    );
    await expect(
      authorizationOutcome(PlayersResolver, "addPushSubScription", { user: testPlayer([]) })
    ).resolves.toBe("allowed");
  });
});

describe("PlayersResolver — updatePlayer (BAD-469)", () => {
  let resolver: PlayersResolver;
  let transaction: { commit: jest.Mock; rollback: jest.Mock };
  const PLAYER_ID = "11111111-2222-4333-8444-555555555555";

  const storedPlayer = (sub: string | null) => {
    const player = {
      id: PLAYER_ID,
      sub,
      update: jest.fn(async () => player),
    };
    return player;
  };

  beforeEach(async () => {
    transaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlayersResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn().mockResolvedValue(transaction) } },
        { provide: PointsService, useValue: {} },
        { provide: RankingSystemService, useValue: {} },
        { provide: PlayerAssociationService, useValue: {} },
        { provide: PlayerTeamsLoaderService, useValue: {} },
      ],
    }).compile();
    resolver = module.get<PlayersResolver>(PlayersResolver);
    jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it("needs the global edit-any:player claim", async () => {
    const args = { data: { id: PLAYER_ID } };
    await expect(
      authorizationOutcome(PlayersResolver, "updatePlayer", {
        args,
        user: testPlayer([`${PLAYER_ID}_edit:player`]),
      })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(PlayersResolver, "updatePlayer", {
        args,
        user: testPlayer(["edit-any:player"]),
      })
    ).resolves.toBe("allowed");
  });

  it.each([
    ["the stored login", "auth0|me", "auth0|me"],
    ["the stored login with spaces", "auth0|me", " auth0|me "],
    ["the placeholder for no login", null, "N/A"],
  ])("leaves the login alone when the form sends %s", async (_label, stored, sent) => {
    const player = storedPlayer(stored);
    jest.spyOn(Player, "findByPk").mockResolvedValue(player as unknown as Player);

    await resolver.updatePlayer(ADMIN, { id: PLAYER_ID, firstName: "New", sub: sent } as never);

    expect(player.update).toHaveBeenCalledWith(
      { id: PLAYER_ID, firstName: "New" },
      expect.anything()
    );
  });

  it("records an unlinked login (BAD-473)", async () => {
    const player = storedPlayer("auth0|me");
    jest.spyOn(Player, "findByPk").mockResolvedValue(player as unknown as Player);
    const audit = jest.mocked(AuditService.record);

    await resolver.updatePlayer(ADMIN, { id: PLAYER_ID, sub: "" } as never);

    expect(audit).toHaveBeenCalledWith(
      {
        action: LoggingAction.ProfileUnlinked,
        actorId: "admin-1",
        entity: "Player",
        id: PLAYER_ID,
        before: { sub: "auth0|me" },
        after: { sub: null },
      },
      transaction
    );
  });

  it("records nothing when the login stays", async () => {
    const player = storedPlayer("auth0|me");
    jest.spyOn(Player, "findByPk").mockResolvedValue(player as unknown as Player);
    const audit = jest.mocked(AuditService.record);

    await resolver.updatePlayer(ADMIN, {
      id: PLAYER_ID,
      firstName: "New",
      sub: "auth0|me",
    } as never);

    expect(audit).not.toHaveBeenCalled();
  });

  it.each(["", "N/A", null])("unlinks the login when it is cleared to %p", async (sent) => {
    const player = storedPlayer("auth0|me");
    jest.spyOn(Player, "findByPk").mockResolvedValue(player as unknown as Player);

    await resolver.updatePlayer(ADMIN, { id: PLAYER_ID, sub: sent } as never);

    expect(player.update).toHaveBeenCalledWith({ id: PLAYER_ID, sub: null }, expect.anything());
  });

  it.each([
    ["another login", "auth0|me"],
    ["a login", null],
  ])("refuses setting %s", async (_label, stored) => {
    const player = storedPlayer(stored);
    jest.spyOn(Player, "findByPk").mockResolvedValue(player as unknown as Player);

    await expect(
      resolver.updatePlayer(ADMIN, { id: PLAYER_ID, sub: "auth0|someone-else" } as never)
    ).rejects.toMatchObject({ extensions: { code: "BAD_USER_INPUT", field: "sub" } });
    expect(player.update).not.toHaveBeenCalled();
    expect(transaction.rollback).toHaveBeenCalled();
  });
});

describe("PlayersResolver — games ResolveField (line-up visibility)", () => {
  const HOUR = 60 * 60 * 1000;
  let resolver: PlayersResolver;

  const anonymous = { hasAnyPermission: jest.fn().mockResolvedValue(false) } as unknown as Player;
  const makeUser = (id: string) =>
    ({ id, hasAnyPermission: jest.fn().mockResolvedValue(false) }) as unknown as Player;

  const playedGame = { id: "played", winner: 2, linkType: "competition", linkId: "enc-1" };
  const lineupGame = {
    id: "line-up",
    winner: 0,
    linkType: "competition",
    linkId: "enc-1",
    GamePlayerMembership: { team: 2 },
  };
  const tournamentGame = { id: "tournament", winner: null, linkType: "tournament" };

  const makePlayer = () =>
    ({
      id: "away-player",
      getGames: jest.fn().mockResolvedValue([playedGame, lineupGame, tournamentGame]),
    }) as unknown as Player;

  const mockEncounter = (startsInHours: number) =>
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([
      {
        id: "enc-1",
        date: new Date(Date.now() + startsInHours * HOUR),
        homeTeamId: "home-team",
        awayTeamId: "away-team",
      },
    ] as never);

  const ids = (games: unknown[]) => (games as { id: string }[]).map((game) => game.id);

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PlayersResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: PointsService, useValue: {} },
        {
          provide: RankingSystemService,
          useValue: { getPrimary: jest.fn(), getById: jest.fn() },
        },
        {
          provide: PlayerAssociationService,
          useValue: { getPrimaryRankingLastPlaces: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: PlayerTeamsLoaderService,
          useValue: { teams: jest.fn().mockResolvedValue([]) },
        },
      ],
    }).compile();

    resolver = module.get<PlayersResolver>(PlayersResolver);

    jest.spyOn(Team, "findAll").mockResolvedValue([
      { id: "home-team", clubId: "home-club", captainId: "home-captain" },
      { id: "away-team", clubId: "away-club", captainId: "away-captain" },
    ] as unknown as Team[]);
    jest.spyOn(TeamPlayerMembership, "findAll").mockResolvedValue([]);
    jest.spyOn(Assembly, "findAll").mockResolvedValue([]);
  });

  afterEach(() => jest.restoreAllMocks());

  it("leaves a game that is only a line-up out for an anonymous caller", async () => {
    mockEncounter(24);

    expect(ids(await resolver.games(anonymous, makePlayer(), {} as ListArgs))).toEqual([
      "played",
      "tournament",
    ]);
  });

  it("leaves it out for the opposing captain before the start", async () => {
    mockEncounter(24);

    expect(
      ids(await resolver.games(makeUser("home-captain"), makePlayer(), {} as ListArgs))
    ).toEqual(["played", "tournament"]);
  });

  it("includes it for the opposing captain from the start", async () => {
    mockEncounter(-1);

    expect(
      ids(await resolver.games(makeUser("home-captain"), makePlayer(), {} as ListArgs))
    ).toEqual(["played", "line-up", "tournament"]);
  });

  it("includes it for the own captain and for the player themself", async () => {
    mockEncounter(24);

    expect(
      ids(await resolver.games(makeUser("away-captain"), makePlayer(), {} as ListArgs))
    ).toEqual(["played", "line-up", "tournament"]);
    expect(
      ids(await resolver.games(makeUser("away-player"), makePlayer(), {} as ListArgs))
    ).toEqual(["played", "line-up", "tournament"]);
  });
});

describe("PlayersResolver authorization (declared policies)", () => {
  it.each([
    ["createPlayer", ["add:player"]],
    ["updatePlayer", ["edit-any:player"]],
    ["removePlayer", ["delete:player"]],
    ["recalculatePlayerRankingPoints", ["re-sync:points"]],
  ] as const)("%s needs one of %j", async (method, permissions) => {
    await expectRequiresAny(PlayersResolver, method, permissions);
  });
});
