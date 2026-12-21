import { Test, TestingModule } from "@nestjs/testing";
import { NotFoundException } from "@nestjs/common";
import { Sequelize } from "sequelize-typescript";
import { getQueueToken } from "@nestjs/bull";
import { RankingSystemService } from "@badman/backend-ranking";
import {
  EncounterCompetition,
  Game,
  GameNewInput,
  GamePlayerMembership,
  GameUpdateInput,
  Player,
  RankingLastPlace,
  RankingSystem,
} from "@badman/backend-database";
import { Sync, SyncQueue } from "@badman/backend-queue";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../utils/error-codes";
import { GamesResolver } from "./game.resolver";
import { EncounterListLoaderService } from "../../loaders";
const makeEncounterLoaderMock = () => ({
  location: jest.fn().mockResolvedValue(null),
  games: jest.fn().mockResolvedValue([]),
  gamePlayers: jest.fn().mockResolvedValue([]),
  rankingPoints: jest.fn().mockResolvedValue([]),
  latestChange: jest.fn().mockResolvedValue(null),
  changeDates: jest.fn().mockResolvedValue([]),
  assemblies: jest.fn().mockResolvedValue([]),
});

describe("GamesResolver — players ResolveField (cache)", () => {
  let resolver: GamesResolver;
  let rankingSystemService: { getPrimary: jest.Mock };
  let encounterLoader: ReturnType<typeof makeEncounterLoaderMock>;

  beforeEach(async () => {
    rankingSystemService = {
      getPrimary: jest.fn(),
    };
    encounterLoader = makeEncounterLoaderMock();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GamesResolver,
        {
          provide: Sequelize,
          useValue: {
            transaction: jest.fn(),
          },
        },
        {
          provide: RankingSystemService,
          useValue: rankingSystemService,
        },
        {
          provide: getQueueToken(SyncQueue),
          useValue: { add: jest.fn() },
        },
        {
          provide: EncounterListLoaderService,
          useValue: encounterLoader,
        },
      ],
    }).compile();

    resolver = module.get<GamesResolver>(GamesResolver);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const buildGame = (
    memberships: Array<{ single: number | null; double: number | null; mix: number | null }>
  ) => {
    const gamePlayers = memberships.map((m, i) => {
      const gpm = {
        single: m.single,
        double: m.double,
        mix: m.mix,
        toJSON: () => ({ single: m.single, double: m.double, mix: m.mix }),
      };
      const player = {
        id: `player-${i}`,
        toJSON: () => ({ id: `player-${i}` }),
      };
      return { player, membership: gpm };
    });

    // The players come from the request-scoped loader (BAD-415).
    encounterLoader.gamePlayers.mockResolvedValue(gamePlayers);
    return { id: "game-1" } as unknown as Game;
  };

  it("does NOT call rankingSystemService.getPrimary when all memberships have non-null rankings", async () => {
    const game = buildGame([
      { single: 5, double: 5, mix: 5 },
      { single: 3, double: 4, mix: 6 },
    ]);

    await resolver.players(game);

    expect(rankingSystemService.getPrimary).not.toHaveBeenCalled();
  });

  it("calls rankingSystemService.getPrimary exactly once when any membership has a null ranking", async () => {
    rankingSystemService.getPrimary.mockResolvedValue({
      id: "primary-id",
      amountOfLevels: 12,
      maxDiffLevels: 2,
    } as unknown as RankingSystem);

    const game = buildGame([
      { single: 5, double: null, mix: 5 },
      { single: 3, double: 4, mix: 6 },
    ]);

    await resolver.players(game);

    expect(rankingSystemService.getPrimary).toHaveBeenCalledTimes(1);
  });

  it("throws NotFoundException when getPrimary returns null and a fallback is needed", async () => {
    rankingSystemService.getPrimary.mockResolvedValue(null);

    const game = buildGame([{ single: null, double: null, mix: null }]);

    await expect(resolver.players(game)).rejects.toThrow(NotFoundException);
    await expect(resolver.players(game)).rejects.toThrow("No primary ranking system found");
  });
});

describe("GamesResolver — result rights", () => {
  const HOUR = 60 * 60 * 1000;
  let resolver: GamesResolver;
  let tx: { commit: jest.Mock; rollback: jest.Mock };
  let syncQueue: { add: jest.Mock; getJob: jest.Mock };

  const userWith = (id: string, claims: string[] = []) =>
    ({
      id,
      hasAnyPermission: jest.fn(async (permissions: string[]) =>
        permissions.some((permission) => claims.includes(permission))
      ),
    }) as unknown as Player;

  const gameLeader = userWith("leader-uuid");
  const encounterAdmin = userWith("admin-uuid", ["change-any:encounter"]);
  const homeClubAdmin = userWith("home-admin-uuid", ["home-club_enter:results"]);

  const encounterStartedAgo = (hours: number) =>
    ({
      id: "enc-uuid",
      gameLeaderId: "leader-uuid",
      date: new Date(Date.now() - hours * HOUR),
    }) as unknown as EncounterCompetition;

  const newGame = { linkId: "enc-uuid", linkType: "competition", order: 1 } as GameNewInput;
  const gameUpdate = {
    linkId: "enc-uuid",
    gameId: "game-uuid",
    set1Team1: 21,
    set1Team2: 10,
    set2Team1: 21,
    set2Team2: 15,
  } as GameUpdateInput;

  async function expectWindowClosed(promise: Promise<unknown>) {
    const error = await promise.catch((e) => e);
    expect(error).toBeInstanceOf(GraphQLError);
    expect((error as GraphQLError).extensions["code"]).toBe(ErrorCode.RESULT_EDIT_WINDOW_CLOSED);
  }

  beforeEach(async () => {
    tx = { commit: jest.fn(), rollback: jest.fn() };
    syncQueue = { add: jest.fn(), getJob: jest.fn().mockResolvedValue(null) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GamesResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn().mockResolvedValue(tx) } },
        { provide: RankingSystemService, useValue: { getPrimary: jest.fn() } },
        { provide: getQueueToken(SyncQueue), useValue: syncQueue },
        {
          provide: EncounterListLoaderService,
          useValue: makeEncounterLoaderMock(),
        },
      ],
    }).compile();

    resolver = module.get<GamesResolver>(GamesResolver);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("createGame", () => {
    let createSpy: jest.SpyInstance;

    beforeEach(() => {
      createSpy = jest.spyOn(Game, "create").mockResolvedValue({ id: "game-uuid" } as Game);
    });

    it("lets the game leader add a game within 36 hours", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(2));

      await expect(resolver.createGame(newGame, gameLeader)).resolves.toEqual({ id: "game-uuid" });
      expect(tx.commit).toHaveBeenCalled();
    });

    it("stops the game leader once 36 hours have passed", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(37));

      await expectWindowClosed(resolver.createGame(newGame, gameLeader));
      expect(createSpy).not.toHaveBeenCalled();
      expect(tx.rollback).toHaveBeenCalled();
    });

    it("lets an encounter admin add a game after 36 hours", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(37));

      await expect(resolver.createGame(newGame, encounterAdmin)).resolves.toEqual({
        id: "game-uuid",
      });
    });

    it("keeps rejecting anyone else, including the home club admin", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(2));

      await expect(resolver.createGame(newGame, homeClubAdmin)).rejects.toThrow(
        "You are not the game leader"
      );
      expect(createSpy).not.toHaveBeenCalled();
    });
  });

  describe("updateGame", () => {
    let game: Game;
    let findGameSpy: jest.SpyInstance;

    beforeEach(() => {
      game = { id: "game-uuid", linkId: "enc-uuid", playedAt: null, winner: 0 } as unknown as Game;
      game.update = jest.fn().mockResolvedValue(game);
      findGameSpy = jest.spyOn(Game, "findByPk").mockResolvedValue(game);
    });

    it("lets the game leader correct a game within 36 hours", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(2));

      await expect(resolver.updateGame(gameUpdate, gameLeader)).resolves.toBe(game);
      expect(game.update).toHaveBeenCalled();
    });

    it("stops the game leader once 36 hours have passed", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(37));

      await expectWindowClosed(resolver.updateGame(gameUpdate, gameLeader));
      expect(findGameSpy).not.toHaveBeenCalled();
      expect(tx.rollback).toHaveBeenCalled();
    });

    it("refuses a game of another encounter (BAD-469)", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(2));
      (game as { linkId?: string }).linkId = "other-encounter";

      await expect(resolver.updateGame(gameUpdate, gameLeader)).rejects.toMatchObject({
        extensions: { code: "BAD_USER_INPUT", field: "gameId" },
      });
      expect(game.update).not.toHaveBeenCalled();
      expect(tx.rollback).toHaveBeenCalled();
    });

    it("lets an encounter admin correct a game after 36 hours", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(37));

      await expect(resolver.updateGame(gameUpdate, encounterAdmin)).resolves.toBe(game);
      expect(game.update).toHaveBeenCalled();
    });

    it("keeps rejecting anyone else, including the home club admin", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(2));

      await expect(resolver.updateGame(gameUpdate, homeClubAdmin)).rejects.toThrow(
        "You are not the game leader"
      );
      expect(findGameSpy).not.toHaveBeenCalled();
    });
  });

  describe("after the encounter is finished", () => {
    const finishedEncounter = () =>
      ({ ...encounterStartedAgo(2), finished: true }) as unknown as EncounterCompetition;
    const currentPlayers = [
      { id: "p1", GamePlayerMembership: { team: 1, player: 1 } },
      { id: "p2", GamePlayerMembership: { team: 2, player: 1 } },
    ];
    let game: Game;

    beforeEach(() => {
      game = {
        id: "game-uuid",
        linkId: "enc-uuid",
        playedAt: null,
        winner: 0,
        players: currentPlayers,
      } as unknown as Game;
      game.update = jest.fn().mockResolvedValue(game);
      game.changed = jest.fn() as unknown as Game["changed"];
      game.save = jest.fn().mockResolvedValue(game);
      jest.spyOn(Game, "findByPk").mockResolvedValue(game);
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(finishedEncounter());
      jest.spyOn(RankingLastPlace, "findOne").mockResolvedValue(null);
      jest.spyOn(GamePlayerMembership, "findAll").mockResolvedValue([]);
      jest.spyOn(GamePlayerMembership, "bulkCreate").mockResolvedValue([]);
      jest.spyOn(GamePlayerMembership, "destroy").mockResolvedValue(0);
    });

    const withPlayers = (players: Array<{ id: string; team: number; player: number }>) =>
      ({
        ...gameUpdate,
        players: players.map((p) => ({ ...p, systemId: "system-uuid" })),
      }) as GameUpdateInput;

    it("refuses the game leader a change of players with ENCOUNTER_FINISHED", async () => {
      const warn = jest.spyOn(resolver["logger"], "warn").mockImplementation();

      const error = await resolver
        .updateGame(
          withPlayers([
            { id: "p1", team: 1, player: 1 },
            { id: "p3", team: 2, player: 1 },
          ]),
          gameLeader
        )
        .catch((e) => e);

      expect((error as GraphQLError).extensions).toEqual({
        code: ErrorCode.ENCOUNTER_FINISHED,
        encounterId: "enc-uuid",
      });
      expect(game.update).not.toHaveBeenCalled();
      expect(tx.rollback).toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(ErrorCode.ENCOUNTER_FINISHED));
    });

    it("refuses the game leader swapping a player to the other side", async () => {
      await expect(
        resolver.updateGame(
          withPlayers([
            { id: "p1", team: 2, player: 1 },
            { id: "p2", team: 1, player: 1 },
          ]),
          gameLeader
        )
      ).rejects.toMatchObject({ extensions: { code: ErrorCode.ENCOUNTER_FINISHED } });
    });

    it("lets the game leader correct scores when the same players are sent", async () => {
      await expect(
        resolver.updateGame(
          withPlayers([
            { id: "p2", team: 2, player: 1 },
            { id: "p1", team: 1, player: 1 },
          ]),
          gameLeader
        )
      ).resolves.toBe(game);
      expect(game.update).toHaveBeenCalled();
    });

    it("lets the game leader correct scores without sending players", async () => {
      await expect(resolver.updateGame(gameUpdate, gameLeader)).resolves.toBe(game);
    });

    it("lets an encounter admin change the players", async () => {
      await expect(
        resolver.updateGame(withPlayers([{ id: "p9", team: 1, player: 1 }]), encounterAdmin)
      ).resolves.toBe(game);
    });

    it("refuses the game leader a new game with players", async () => {
      const createSpy = jest.spyOn(Game, "create");

      await expect(
        resolver.createGame(
          {
            ...newGame,
            players: [{ id: "p1", team: 1, player: 1, systemId: "system-uuid" }],
          } as unknown as GameNewInput,
          gameLeader
        )
      ).rejects.toMatchObject({ extensions: { code: ErrorCode.ENCOUNTER_FINISHED } });
      expect(createSpy).not.toHaveBeenCalled();
    });
  });

  describe("score checks (BAD-458)", () => {
    const sets = { set1Team1: 21, set1Team2: 10, set2Team1: 21, set2Team2: 15 };

    async function expectRefused(promise: Promise<unknown>, errors: unknown[]) {
      const error = await promise.catch((e) => e);
      expect(error).toBeInstanceOf(GraphQLError);
      expect((error as GraphQLError).extensions).toEqual({
        code: ErrorCode.VALIDATION_FAILED,
        issue: "game-score",
        errors,
      });
    }

    beforeEach(() => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterStartedAgo(2));
    });

    describe("createGame", () => {
      let createSpy: jest.SpyInstance;
      let scoreSpy: jest.SpyInstance;

      beforeEach(() => {
        createSpy = jest.spyOn(Game, "create").mockResolvedValue({ id: "game-uuid" } as Game);
        scoreSpy = jest.spyOn(Game, "updateEncounterScore").mockResolvedValue(undefined);
      });

      it("refuses an impossible score, also for an encounter admin, before writing", async () => {
        await expectRefused(
          resolver.createGame({ ...newGame, ...sets, set1Team2: 20 }, encounterAdmin),
          [{ reason: "set-score", set: 1 }]
        );
        expect(createSpy).not.toHaveBeenCalled();
        expect(tx.rollback).toHaveBeenCalled();
        expect(tx.commit).not.toHaveBeenCalled();
      });

      it("refuses a winner that contradicts the sets", async () => {
        await expectRefused(resolver.createGame({ ...newGame, ...sets, winner: 2 }, gameLeader), [
          { reason: "winner-mismatch" },
        ]);
        expect(createSpy).not.toHaveBeenCalled();
      });

      it("stores the winner the sets decide when none was sent", async () => {
        await resolver.createGame({ ...newGame, ...sets }, gameLeader);

        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ winner: 1 }), {
          transaction: tx,
        });
        expect(scoreSpy).toHaveBeenCalled();
      });

      it("accepts any score with a special winner code", async () => {
        await resolver.createGame(
          { ...newGame, set1Team1: 15, set1Team2: 10, winner: 12 },
          gameLeader
        );

        expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ winner: 12 }), {
          transaction: tx,
        });
      });
    });

    describe("updateGame", () => {
      let game: Game;

      beforeEach(() => {
        game = {
          id: "game-uuid",
          linkId: "enc-uuid",
          playedAt: null,
          ...sets,
          winner: 1,
        } as unknown as Game;
        game.update = jest.fn().mockResolvedValue(game);
        jest.spyOn(Game, "findByPk").mockResolvedValue(game);
      });

      it("refuses a third set after two won sets, before writing", async () => {
        await expectRefused(
          resolver.updateGame({ ...gameUpdate, set3Team1: 21, set3Team2: 12 }, encounterAdmin),
          [{ reason: "third-set-after-two-nil", set: 3 }]
        );
        expect(game.update).not.toHaveBeenCalled();
        expect(tx.rollback).toHaveBeenCalled();
      });

      it("checks the stored sets when only the winner is sent", async () => {
        await expectRefused(
          resolver.updateGame(
            { linkId: "enc-uuid", gameId: "game-uuid", winner: 2 } as never,
            gameLeader
          ),
          [{ reason: "winner-mismatch" }]
        );
        expect(game.update).not.toHaveBeenCalled();
      });

      it("stores the winner the new sets decide", async () => {
        await resolver.updateGame(
          { ...gameUpdate, set1Team1: 10, set1Team2: 21, set2Team1: 19, set2Team2: 21, winner: 0 },
          gameLeader
        );

        expect(game.update).toHaveBeenCalledWith(expect.objectContaining({ winner: 2 }), {
          transaction: tx,
        });
      });

      it("skips the checks for a game that toernooi.nl marked as a retirement", async () => {
        (game as { status?: string }).status = "RETIREMENT";

        await resolver.updateGame(
          { ...gameUpdate, set2Team1: 15, set2Team2: 10, winner: 1 },
          gameLeader
        );

        expect(game.update).toHaveBeenCalledWith(expect.objectContaining({ winner: 1 }), {
          transaction: tx,
        });
      });
    });
  });

  describe("updateGame — toernooi.nl push", () => {
    let game: Game;

    const unsyncedResult = (overrides: Partial<EncounterCompetition> = {}) =>
      ({
        ...encounterStartedAgo(2),
        visualCode: "123",
        finished: true,
        enteredOn: new Date(),
        scoresSyncedAt: null,
        ...overrides,
      }) as unknown as EncounterCompetition;

    const playerChange = {
      ...gameUpdate,
      players: [{ id: "player-new", team: 1, player: 1, systemId: "system-uuid" }],
    } as GameUpdateInput;

    beforeEach(() => {
      game = { id: "game-uuid", linkId: "enc-uuid", playedAt: null, winner: 0 } as unknown as Game;
      game.update = jest.fn().mockResolvedValue(game);
      game.changed = jest.fn() as unknown as Game["changed"];
      game.save = jest.fn().mockResolvedValue(game);
      jest.spyOn(Game, "findByPk").mockResolvedValue(game);
      jest.spyOn(RankingLastPlace, "findOne").mockResolvedValue(null);
      jest.spyOn(GamePlayerMembership, "findAll").mockResolvedValue([]);
      jest.spyOn(GamePlayerMembership, "bulkCreate").mockResolvedValue([]);
      jest.spyOn(GamePlayerMembership, "destroy").mockResolvedValue(1);
    });

    it("requests the push after the commit for a finished, unsynced result", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(unsyncedResult());

      await resolver.updateGame(playerChange, encounterAdmin);

      expect(syncQueue.add).toHaveBeenCalledWith(
        Sync.EnterScores,
        { encounterId: "enc-uuid" },
        expect.objectContaining({ jobId: "enter-scores-enc-uuid" })
      );
      expect(tx.commit.mock.invocationCallOrder[0]).toBeLessThan(
        syncQueue.add.mock.invocationCallOrder[0]
      );
    });

    it("retries a push that failed on its data once a player fix is saved", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(unsyncedResult());
      const failed = {
        failedReason: "[GAME_NOT_ENTERED] game 3 has a player without member id",
        finishedOn: Date.now() - 60_000,
        getState: jest.fn().mockResolvedValue("failed"),
        retry: jest.fn().mockResolvedValue(undefined),
      };
      syncQueue.getJob.mockResolvedValue(failed);

      await resolver.updateGame(playerChange, encounterAdmin);

      expect(failed.retry).toHaveBeenCalled();
    });

    it("bumps the game's updatedAt when its players change", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(unsyncedResult());

      await resolver.updateGame(playerChange, encounterAdmin);

      expect(game.changed).toHaveBeenCalledWith("updatedAt", true);
      expect(game.save).toHaveBeenCalledWith({ transaction: tx });
    });

    it("leaves updatedAt alone when no players are sent", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(unsyncedResult());

      await resolver.updateGame(gameUpdate, gameLeader);

      expect(game.save).not.toHaveBeenCalled();
    });

    it.each([
      ["the result was already synced", { scoresSyncedAt: new Date() }],
      ["the encounter is not finished", { finished: false }],
      ["the result is not entered", { enteredOn: undefined }],
    ])("does not request a push when %s", async (_, overrides) => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(unsyncedResult(overrides));

      await resolver.updateGame(playerChange, encounterAdmin);

      expect(syncQueue.getJob).not.toHaveBeenCalled();
      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("does not push when the update rolls back", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(unsyncedResult());
      game.update = jest.fn().mockRejectedValue(new Error("DB failure"));

      await expect(resolver.updateGame(playerChange, encounterAdmin)).rejects.toThrow("DB failure");

      expect(tx.rollback).toHaveBeenCalled();
      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("returns the saved game when the queue fails after the commit", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(unsyncedResult());
      syncQueue.add.mockRejectedValue(new Error("redis down"));

      await expect(resolver.updateGame(playerChange, encounterAdmin)).resolves.toBe(game);
    });
  });
});

describe("GamesResolver — rankingPoints (BAD-415, S2 B1 and B4)", () => {
  it("batches ranking points without arguments and keeps the old query when the client filters", async () => {
    const encounterLoader = makeEncounterLoaderMock();
    encounterLoader.rankingPoints.mockResolvedValue([{ id: "r1" }]);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GamesResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn() } },
        { provide: RankingSystemService, useValue: {} },
        { provide: getQueueToken(SyncQueue), useValue: { add: jest.fn() } },
        { provide: EncounterListLoaderService, useValue: encounterLoader },
      ],
    }).compile();
    const resolver = module.get(GamesResolver);
    const game = {
      id: "game-1",
      getRankingPoints: jest.fn().mockResolvedValue([{ id: "filtered" }]),
    } as unknown as Game;

    expect(await resolver.rankingPoints(game, {} as never)).toEqual([{ id: "r1" }]);
    expect(encounterLoader.rankingPoints).toHaveBeenCalledWith("game-1", {});
    // A plain filter is batched too, keyed on the filter (BAD-415, B4).
    expect(await resolver.rankingPoints(game, { where: { systemId: "s1" } } as never)).toEqual([
      { id: "r1" },
    ]);
    expect(encounterLoader.rankingPoints).toHaveBeenLastCalledWith("game-1", { systemId: "s1" });
    // An operator, order or paging keep the per-game query.
    expect(
      await resolver.rankingPoints(game, { where: { systemId: "s1" }, take: 5 } as never)
    ).toEqual([{ id: "filtered" }]);
    expect(await resolver.rankingPoints(game, { where: { points: { $gt: 0 } } } as never)).toEqual([
      { id: "filtered" },
    ]);
    expect(
      await resolver.rankingPoints(game, {
        where: { systemId: "s1" },
        order: [{ field: "points", direction: "DESC" }],
      } as never)
    ).toEqual([{ id: "filtered" }]);
    expect(
      await resolver.rankingPoints(game, { where: { systemId: "s1" }, skip: 10 } as never)
    ).toEqual([{ id: "filtered" }]);
    expect(game.getRankingPoints).toHaveBeenCalledTimes(4);
  });
});
