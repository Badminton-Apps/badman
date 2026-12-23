import {
  EncounterCompetition,
  findLatestRankingPlaces,
  Game,
  GamePlayerMembership,
  Player,
  RankingSystem,
} from "@badman/backend-database";
import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import { VisualService, XmlMatchTypeID, XmlScoreStatus } from "@badman/backend-visual";
import { GameLinkType, GameStatus } from "@badman/utils";
import { CompetitionSyncGameProcessor } from "../game";

jest.mock("@badman/backend-database", () => ({
  EncounterCompetition: { findByPk: jest.fn() },
  Game: {
    findAll: jest.fn(),
    updateEncounterScore: jest.fn().mockResolvedValue(undefined),
  },
  GamePlayerMembership: Object.assign(
    jest.fn().mockImplementation((values: Record<string, unknown>) => ({
      ...values,
      toJSON: () => values,
    })),
    {
      destroy: jest.fn().mockResolvedValue(undefined),
      bulkCreate: jest.fn().mockResolvedValue(undefined),
    }
  ),
  Player: {
    findOne: jest.fn().mockResolvedValue(null),
  },
  RankingSystem: {
    findOne: jest.fn(),
  },
  findLatestRankingPlaces: jest.fn(),
}));

interface FakeGame {
  id: string;
  linkId: string;
  linkType: string;
  order: number | null;
  visualCode: string | null;
  winner: number | null;
  set1Team1: number | null;
  set1Team2: number | null;
  set2Team1: number | null;
  set2Team2: number | null;
  set3Team1: number | null;
  set3Team2: number | null;
  status: GameStatus | null;
  round: string | null;
  playedAt: Date | null;
  changed: jest.Mock;
  save: jest.Mock;
  players?: unknown[];
}

function makeFakeGame(overrides: Partial<FakeGame> = {}): FakeGame {
  return {
    id: "g1",
    linkId: "enc-1",
    linkType: GameLinkType.COMPETITION,
    order: 1,
    visualCode: "500",
    winner: null,
    set1Team1: null,
    set1Team2: null,
    set2Team1: null,
    set2Team2: null,
    set3Team1: null,
    set3Team2: null,
    status: GameStatus.NORMAL,
    round: null,
    playedAt: new Date("2025-01-01"),
    changed: jest.fn().mockReturnValue(true),
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeXmlMatch(overrides: Record<string, unknown> = {}) {
  return {
    Code: "500",
    MatchOrder: 1,
    MatchTypeID: XmlMatchTypeID.MS,
    Winner: 0,
    ScoreStatus: XmlScoreStatus.Normal,
    RoundName: null,
    MatchTime: null,
    Sets: { Set: [] },
    Team1: { Player1: null, Player2: null },
    Team2: { Player1: null, Player2: null },
    ...overrides,
  };
}

function makeEncounter(overrides: Record<string, unknown> = {}) {
  return {
    id: "enc-1",
    homeTeamId: "team-1",
    awayTeamId: "team-2",
    date: new Date("2025-01-01"),
    finished: false,
    ...overrides,
  };
}

describe("CompetitionSyncGameProcessor — per-field merge policy", () => {
  let processor: CompetitionSyncGameProcessor;
  let visualService: { getTeamMatch: jest.Mock };
  let gamesService: { generateGames: jest.Mock };
  let fakeGame: FakeGame;

  beforeEach(() => {
    jest.clearAllMocks();

    visualService = { getTeamMatch: jest.fn() };
    // generateGames returns all games of the encounter; serve them from the Game.findAll mock.
    gamesService = { generateGames: jest.fn(() => (Game.findAll as jest.Mock)()) };

    fakeGame = makeFakeGame();

    (RankingSystem.findOne as jest.Mock).mockResolvedValue({
      id: "rs-1",
      amountOfLevels: 12,
      maxDiffLevels: 2,
    });
    (findLatestRankingPlaces as jest.Mock).mockResolvedValue(new Map());
    (EncounterCompetition.findByPk as jest.Mock).mockImplementation(async (id: string) => ({
      id,
      finished: false,
      fresh: true,
    }));
    (Game.findAll as jest.Mock).mockResolvedValue([fakeGame]);
    (Player.findOne as jest.Mock).mockResolvedValue(null);
    (GamePlayerMembership.destroy as jest.Mock).mockResolvedValue(undefined);
    (GamePlayerMembership.bulkCreate as jest.Mock).mockResolvedValue(undefined);

    processor = new CompetitionSyncGameProcessor(
      { Code: "TOURN-1" } as never,
      visualService as unknown as VisualService,
      gamesService as unknown as EncounterGamesGenerationService,
      { transaction: {} as never }
    );

    processor.encounters = [{ encounter: makeEncounter() as never, internalId: 100 }];
  });

  describe("local filled, toernooi empty", () => {
    it("preserves local winner when toernooi sends Winner=0 (NOT_YET_PLAYED)", async () => {
      fakeGame.winner = 1;
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Winner: 0 })]);

      await processor.process();

      expect(fakeGame.winner).toBe(1);
    });

    it("preserves local status WALKOVER when toernooi sends default ScoreStatus=Normal", async () => {
      fakeGame.status = GameStatus.WALKOVER;
      fakeGame.winner = 1;
      visualService.getTeamMatch.mockResolvedValue([
        makeXmlMatch({ Winner: 0, ScoreStatus: XmlScoreStatus.Normal }),
      ]);

      await processor.process();

      expect(fakeGame.status).toBe(GameStatus.WALKOVER);
    });

    it("preserves local set scores when toernooi has no sets", async () => {
      fakeGame.set1Team1 = 21;
      fakeGame.set1Team2 = 19;
      fakeGame.set2Team1 = 18;
      fakeGame.set2Team2 = 21;
      fakeGame.set3Team1 = 21;
      fakeGame.set3Team2 = 15;
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Sets: { Set: [] } })]);

      await processor.process();

      expect(fakeGame.set1Team1).toBe(21);
      expect(fakeGame.set1Team2).toBe(19);
      expect(fakeGame.set2Team1).toBe(18);
      expect(fakeGame.set2Team2).toBe(21);
      expect(fakeGame.set3Team1).toBe(21);
      expect(fakeGame.set3Team2).toBe(15);
    });

    it("preserves all local fields together (full scored game, toernooi empty slot)", async () => {
      fakeGame.winner = 1;
      fakeGame.set1Team1 = 21;
      fakeGame.set1Team2 = 19;
      fakeGame.status = GameStatus.NORMAL;
      visualService.getTeamMatch.mockResolvedValue([
        makeXmlMatch({
          Winner: 0,
          ScoreStatus: XmlScoreStatus.Normal,
          Sets: { Set: [] },
        }),
      ]);

      await processor.process();

      expect(fakeGame.winner).toBe(1);
      expect(fakeGame.set1Team1).toBe(21);
      expect(fakeGame.set1Team2).toBe(19);
      expect(fakeGame.status).toBe(GameStatus.NORMAL);
    });
  });

  describe("toernooi wins when it has real data", () => {
    it("overwrites local winner with toernooi Winner > 0", async () => {
      fakeGame.winner = 1;
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Winner: 2 })]);

      await processor.process();

      expect(fakeGame.winner).toBe(2);
    });

    it("overwrites local status when toernooi sends non-Normal ScoreStatus", async () => {
      fakeGame.status = GameStatus.NORMAL;
      visualService.getTeamMatch.mockResolvedValue([
        makeXmlMatch({ Winner: 0, ScoreStatus: XmlScoreStatus.Walkover }),
      ]);

      await processor.process();

      expect(fakeGame.status).toBe(GameStatus.WALKOVER);
    });

    it("overwrites local set scores when toernooi has sets", async () => {
      fakeGame.set1Team1 = null;
      fakeGame.set1Team2 = null;
      visualService.getTeamMatch.mockResolvedValue([
        makeXmlMatch({ Sets: { Set: [{ Team1: 21, Team2: 15 }] } }),
      ]);

      await processor.process();

      expect(fakeGame.set1Team1).toBe(21);
      expect(fakeGame.set1Team2).toBe(15);
    });
  });

  describe("membership protection", () => {
    it("does not rewrite player memberships when the game already had a winner", async () => {
      fakeGame.winner = 1;
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Winner: 2 })]);

      await processor.process();

      expect(GamePlayerMembership.destroy).not.toHaveBeenCalled();
      expect(GamePlayerMembership.bulkCreate).not.toHaveBeenCalled();
    });

    it("rewrites memberships when the local game had no winner yet", async () => {
      fakeGame.winner = null;
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Winner: 2 })]);

      await processor.process();

      expect(GamePlayerMembership.destroy).toHaveBeenCalled();
      expect(GamePlayerMembership.bulkCreate).toHaveBeenCalled();
    });
  });

  describe("game player ranking lookups (BAD-416, D4)", () => {
    const makePlayer = (id: string) => ({
      id,
      toJSON: () => ({ id }),
      getRankingPlaces: jest.fn().mockResolvedValue([]),
    });
    const xmlPlayer = (memberId: string) => ({ MemberID: memberId });
    let players: Map<string, ReturnType<typeof makePlayer>>;

    beforeEach(() => {
      players = new Map(["p1", "p2", "p3", "p4"].map((id) => [`m-${id}`, makePlayer(id)]));
      processor.players = players as never;
    });

    const singles = (code: string, order: number, home: string, away: string) =>
      makeXmlMatch({
        Code: code,
        MatchOrder: order,
        Winner: 1,
        Team1: { Player1: xmlPlayer(`m-${home}`), Player2: null },
        Team2: { Player1: xmlPlayer(`m-${away}`), Player2: null },
      });

    it("does not look up rankings for games that already had a winner", async () => {
      fakeGame.winner = 1;
      visualService.getTeamMatch.mockResolvedValue([singles("500", 1, "p1", "p2")]);

      await processor.process();

      expect(findLatestRankingPlaces).not.toHaveBeenCalled();
      for (const player of players.values()) {
        expect(player.getRankingPlaces).not.toHaveBeenCalled();
      }
    });

    it("looks up the players of all games of an encounter in one query", async () => {
      const game2 = makeFakeGame({ id: "g2", order: 2, visualCode: "501" });
      (Game.findAll as jest.Mock).mockResolvedValue([fakeGame, game2]);
      visualService.getTeamMatch.mockResolvedValue([
        singles("500", 1, "p1", "p2"),
        singles("501", 2, "p3", "p1"),
      ]);

      await processor.process();

      expect(findLatestRankingPlaces).toHaveBeenCalledTimes(1);
      const [options] = (findLatestRankingPlaces as jest.Mock).mock.calls[0];
      expect([...options.playerIds].sort()).toEqual(["p1", "p2", "p3"]);
      expect(options).toMatchObject({ systemId: "rs-1", onOrBefore: "2025-01-01" });
      for (const player of players.values()) {
        expect(player.getRankingPlaces).not.toHaveBeenCalled();
      }
    });

    it("stores each player's levels, with the protected defaults for players without a place", async () => {
      (findLatestRankingPlaces as jest.Mock).mockResolvedValue(
        new Map([["p1", { playerId: "p1", single: 5, double: 6, mix: 7 }]])
      );
      visualService.getTeamMatch.mockResolvedValue([singles("500", 1, "p1", "p2")]);

      await processor.process();

      const [memberships] = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls[0];
      expect(memberships).toEqual([
        expect.objectContaining({
          playerId: "p1",
          team: 1,
          player: 1,
          single: 5,
          double: 6,
          mix: 7,
        }),
        expect.objectContaining({
          playerId: "p2",
          team: 2,
          player: 1,
          single: 12,
          double: 12,
          mix: 12,
        }),
      ]);
    });

    it("stores doubles positions and leaves out a partner equal to the first player", async () => {
      visualService.getTeamMatch.mockResolvedValue([
        makeXmlMatch({
          MatchTypeID: XmlMatchTypeID.MD,
          Team1: { Player1: xmlPlayer("m-p1"), Player2: xmlPlayer("m-p2") },
          Team2: { Player1: xmlPlayer("m-p3"), Player2: xmlPlayer("m-p3") },
        }),
      ]);

      await processor.process();

      const [memberships] = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls[0];
      expect(
        memberships.map((m: { playerId: string; team: number; player: number }) => [
          m.playerId,
          m.team,
          m.player,
        ])
      ).toEqual([
        ["p1", 1, 1],
        ["p2", 1, 2],
        ["p3", 2, 1],
      ]);
    });

    it("uses the Brussels calendar date of the game", async () => {
      // 23:30 UTC on 1 January is already 2 January in Brussels.
      fakeGame.playedAt = new Date("2025-01-01T23:30:00Z");
      visualService.getTeamMatch.mockResolvedValue([singles("500", 1, "p1", "p2")]);

      await processor.process();

      expect(findLatestRankingPlaces).toHaveBeenCalledWith(
        expect.objectContaining({ onOrBefore: "2025-01-02" })
      );
    });

    it("looks up once per play date when the games of an encounter differ", async () => {
      const game2 = makeFakeGame({
        id: "g2",
        order: 2,
        visualCode: "501",
        playedAt: new Date("2025-01-08T12:00:00Z"),
      });
      (Game.findAll as jest.Mock).mockResolvedValue([fakeGame, game2]);
      visualService.getTeamMatch.mockResolvedValue([
        singles("500", 1, "p1", "p2"),
        singles("501", 2, "p3", "p4"),
      ]);

      await processor.process();

      const calls = (findLatestRankingPlaces as jest.Mock).mock.calls.map(([o]) => [
        o.onOrBefore,
        [...o.playerIds].sort(),
      ]);
      expect(calls).toEqual([
        ["2025-01-01", ["p1", "p2"]],
        ["2025-01-08", ["p3", "p4"]],
      ]);
    });

    it("does not change the looked-up place when a player plays several games", async () => {
      const place = { playerId: "p1", single: 3, double: 9, mix: 9 };
      (findLatestRankingPlaces as jest.Mock).mockResolvedValue(new Map([["p1", place]]));
      const game2 = makeFakeGame({ id: "g2", order: 2, visualCode: "501" });
      (Game.findAll as jest.Mock).mockResolvedValue([fakeGame, game2]);
      visualService.getTeamMatch.mockResolvedValue([
        singles("500", 1, "p1", "p2"),
        singles("501", 2, "p1", "p3"),
      ]);

      await processor.process();

      expect(place).toEqual({ playerId: "p1", single: 3, double: 9, mix: 9 });
      const calls = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls;
      expect(calls).toHaveLength(2);
      for (const [memberships] of calls) {
        expect(memberships[0]).toMatchObject({ playerId: "p1", single: 3, double: 5, mix: 5 });
      }
    });
  });

  describe("encounter score (BAD-416, D5)", () => {
    it("saves games without hooks and recalculates the encounter score once", async () => {
      const game2 = makeFakeGame({ id: "g2", order: 2, visualCode: "501" });
      (Game.findAll as jest.Mock).mockResolvedValue([fakeGame, game2]);
      visualService.getTeamMatch.mockResolvedValue([
        makeXmlMatch({ Winner: 1 }),
        makeXmlMatch({ Code: "501", MatchOrder: 2, Winner: 2 }),
      ]);

      await processor.process();

      expect(fakeGame.save).toHaveBeenCalledWith(expect.objectContaining({ hooks: false }));
      expect(game2.save).toHaveBeenCalledWith(expect.objectContaining({ hooks: false }));
      expect(Game.updateEncounterScore).toHaveBeenCalledTimes(1);
      // On a fresh copy, like the hook: generation's hooks may have changed the score.
      expect(EncounterCompetition.findByPk).toHaveBeenCalledWith(
        "enc-1",
        expect.objectContaining({ transaction: expect.anything() })
      );
      expect(Game.updateEncounterScore).toHaveBeenCalledWith(
        expect.objectContaining({ id: "enc-1", fresh: true }),
        expect.objectContaining({ transaction: expect.anything() })
      );
    });

    it("does not recalculate the score when no game changed", async () => {
      fakeGame.changed.mockReturnValue(false);
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Winner: 1 })]);

      await processor.process();

      expect(fakeGame.save).not.toHaveBeenCalled();
      expect(Game.updateEncounterScore).not.toHaveBeenCalled();
    });

    it("does not recalculate when the fresh encounter is finished, like the hook", async () => {
      (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue({
        id: "enc-1",
        finished: true,
      });
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Winner: 1 })]);

      await processor.process();

      expect(fakeGame.save).toHaveBeenCalled();
      expect(Game.updateEncounterScore).not.toHaveBeenCalled();
    });
  });

  describe("8-slot invariant", () => {
    it("calls generateGames when encounter has homeTeamId", async () => {
      visualService.getTeamMatch.mockResolvedValue([]);

      await processor.process();

      expect(gamesService.generateGames).toHaveBeenCalledWith("enc-1", expect.anything());
    });

    it("skips generateGames when encounter has no homeTeamId", async () => {
      processor.encounters = [
        { encounter: makeEncounter({ homeTeamId: null }) as never, internalId: 100 },
      ];
      visualService.getTeamMatch.mockResolvedValue([]);

      await processor.process();

      expect(gamesService.generateGames).not.toHaveBeenCalled();
    });

    it("continues sync gracefully when generateGames throws", async () => {
      gamesService.generateGames.mockRejectedValue(new Error("home not found"));
      visualService.getTeamMatch.mockResolvedValue([makeXmlMatch({ Winner: 2 })]);

      await expect(processor.process()).resolves.toBeDefined();
      // Merge still ran — winner got updated
      expect(fakeGame.winner).toBe(2);
    });
  });
});
