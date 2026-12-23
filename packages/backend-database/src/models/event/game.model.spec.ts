import "reflect-metadata";
import { LoggingAction } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Transaction } from "sequelize";
import { Logging } from "../system/logging.model";
import { GamePlayerMembership } from "./game-player.model";
import { EncounterCompetition } from "./competition/encounter-competition.model";
import { Game, WINNER_STATUS } from "./game.model";

const transaction = { id: "tx" } as unknown as Transaction;

function makeGame(overrides: Partial<Game> = {}): Game {
  return {
    id: "game-1",
    linkId: "enc-1",
    linkType: "competition",
    order: 3,
    gameType: "S",
    status: "NORMAL",
    winner: 1,
    set1Team1: 21,
    set1Team2: 18,
    set2Team1: 21,
    set2Team2: 15,
    set3Team1: null,
    set3Team2: null,
    visualCode: "7",
    playedAt: new Date("2026-03-01T15:00:00Z"),
    ...overrides,
  } as unknown as Game;
}

describe("Game delete log", () => {
  let bulkCreateSpy: jest.SpyInstance;
  let membershipSpy: jest.SpyInstance;

  beforeEach(() => {
    bulkCreateSpy = jest.spyOn(Logging, "bulkCreate").mockResolvedValue([]);
    membershipSpy = jest.spyOn(GamePlayerMembership, "findAll").mockResolvedValue([
      { gameId: "game-1", playerId: "p-home", team: 1, player: 1 },
      { gameId: "game-1", playerId: "p-away", team: 2, player: 1 },
    ] as unknown as GamePlayerMembership[]);
  });

  afterEach(() => jest.restoreAllMocks());

  it("logs a deleted competition game with its result and players in the same transaction", async () => {
    await Game.gameDestroyed(makeGame(), { transaction });

    expect(membershipSpy).toHaveBeenCalledWith({ where: { gameId: ["game-1"] }, transaction });
    expect(bulkCreateSpy).toHaveBeenCalledWith(
      [
        {
          action: LoggingAction.GameDeleted,
          meta: {
            gameId: "game-1",
            linkId: "enc-1",
            linkType: "competition",
            order: 3,
            gameType: "S",
            status: "NORMAL",
            winner: 1,
            sets: [
              [21, 18],
              [21, 15],
              [null, null],
            ],
            visualCode: "7",
            playedAt: new Date("2026-03-01T15:00:00Z"),
            players: [
              { playerId: "p-home", team: 1, player: 1 },
              { playerId: "p-away", team: 2, player: 1 },
            ],
          },
        },
      ],
      { transaction }
    );
  });

  it("does not log a deleted tournament game", async () => {
    await Game.gameDestroyed(makeGame({ linkType: "tournament" }), { transaction });

    expect(membershipSpy).not.toHaveBeenCalled();
    expect(bulkCreateSpy).not.toHaveBeenCalled();
  });

  it("logs every competition game a bulk delete is about to remove", async () => {
    const where = { linkId: "enc-1" };
    const findAllSpy = jest
      .spyOn(Game, "findAll")
      .mockResolvedValue([
        makeGame(),
        makeGame({ id: "game-2", order: 4 }),
        makeGame({ id: "game-3", linkType: "tournament" }),
      ]);

    await Game.gamesDestroyed({ where, transaction });

    // Hidden games of a removed event too (BAD-506): the destroy removes them as well.
    expect(findAllSpy).toHaveBeenCalledWith({ where, transaction, paranoid: false });
    expect(membershipSpy).toHaveBeenCalledWith({
      where: { gameId: ["game-1", "game-2"] },
      transaction,
    });
    const [rows] = bulkCreateSpy.mock.calls[0];
    expect(rows.map((row: { meta: { gameId: string } }) => row.meta.gameId)).toEqual([
      "game-1",
      "game-2",
    ]);
    expect(rows[1].meta.players).toEqual([]);
  });

  it("does not log when a bulk delete matches no games", async () => {
    jest.spyOn(Game, "findAll").mockResolvedValue([]);

    await Game.gamesDestroyed({ where: { linkId: "enc-1" }, transaction });

    expect(bulkCreateSpy).not.toHaveBeenCalled();
  });

  it("leaves a bulk delete with individual hooks to the per-game hook", async () => {
    const findAllSpy = jest.spyOn(Game, "findAll");

    await Game.gamesDestroyed({ where: { linkId: "enc-1" }, individualHooks: true, transaction });

    expect(findAllSpy).not.toHaveBeenCalled();
    expect(bulkCreateSpy).not.toHaveBeenCalled();
  });
});

/**
 * An encounter has 8 matches; the team that wins the most matches wins it,
 * and 4-4 is a draw (C320 art. 29, 75§4). A match lost by forfeit or by an
 * absent player (art. 56§1-2, 63§2) or by disqualification (art. 54§11, C800
 * 16.7.2) counts for the other team. A match without players on either side
 * counts for nobody (art. 56§3). A stopped match is left out: whether it
 * counts is still open with Badminton Vlaanderen (S4-V15).
 */
describe("Encounter score (C320 art. 29)", () => {
  const encounterWith = (winners: (number | null)[], current = { home: 0, away: 0 }) =>
    ({
      id: "enc-1",
      homeScore: current.home,
      awayScore: current.away,
      getGames: jest.fn().mockResolvedValue(winners.map((winner) => ({ winner }))),
      update: jest.fn().mockResolvedValue(undefined),
    }) as unknown as EncounterCompetition & { update: jest.Mock };

  beforeEach(() => jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it("counts wins, forfeits, absent players and disqualifications for the right team", async () => {
    const encounter = encounterWith([
      WINNER_STATUS.HOME_TEAM_WIN,
      WINNER_STATUS.HOME_TEAM_WIN,
      WINNER_STATUS.AWAY_TEAM_FORFEIT,
      WINNER_STATUS.AWAY_TEAM_PLAYER_ABSENT,
      WINNER_STATUS.AWAY_TEAM_DISQUALIFIED,
      WINNER_STATUS.AWAY_TEAM_WIN,
      WINNER_STATUS.HOME_TEAM_FORFEIT,
      WINNER_STATUS.HOME_TEAM_PLAYER_ABSENT,
    ]);

    await Game.updateEncounterScore(encounter, { transaction });

    expect(encounter.update).toHaveBeenCalledWith({ homeScore: 5, awayScore: 3 }, { transaction });
  });

  it("records 4-4", async () => {
    const encounter = encounterWith([1, 1, 1, 1, 2, 2, 2, WINNER_STATUS.HOME_TEAM_DISQUALIFIED]);

    await Game.updateEncounterScore(encounter, { transaction });

    expect(encounter.update).toHaveBeenCalledWith({ homeScore: 4, awayScore: 4 }, { transaction });
  });

  it("counts unplayed matches and matches without players for nobody", async () => {
    const encounter = encounterWith([
      1,
      2,
      WINNER_STATUS.NOT_YET_PLAYED,
      null,
      WINNER_STATUS.NO_PLAYERS_PRESENT,
    ]);

    await Game.updateEncounterScore(encounter, { transaction });

    expect(encounter.update).toHaveBeenCalledWith({ homeScore: 1, awayScore: 1 }, { transaction });
  });

  it("leaves an unchanged score alone", async () => {
    const encounter = encounterWith([1, 2], { home: 1, away: 1 });

    await Game.updateEncounterScore(encounter, { transaction });

    expect(encounter.update).not.toHaveBeenCalled();
  });
});
