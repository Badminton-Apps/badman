import { WINNER_STATUS } from "@badman/backend-database";
import { GameStatus } from "@badman/utils";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../utils/error-codes";
import { assertValidGameScore, checkGameScore, checkSetScore, GameScore } from "./game-score";

const sets = (...scores: [number, number][]): GameScore => ({
  set1Team1: scores[0]?.[0] ?? 0,
  set1Team2: scores[0]?.[1] ?? 0,
  set2Team1: scores[1]?.[0] ?? 0,
  set2Team2: scores[1]?.[1] ?? 0,
  set3Team1: scores[2]?.[0] ?? 0,
  set3Team2: scores[2]?.[1] ?? 0,
});

describe("checkSetScore (C800 7.2 to 7.5)", () => {
  it.each([
    [0, 0],
    [21, 0],
    [21, 19],
    [19, 21],
    [22, 20],
    [29, 27],
    [30, 28],
    [30, 29],
    [29, 30],
  ])("accepts %i-%i", (a, b) => {
    expect(checkSetScore(a, b)).toBe(true);
  });

  it.each([
    [21, 20],
    [20, 21],
    [23, 20],
    [22, 21],
    [30, 27],
    [31, 29],
    [31, 0],
    [15, 10],
    [20, 18],
    [1, 0],
    [21, -1],
  ])("refuses %i-%i", (a, b) => {
    expect(checkSetScore(a, b)).toBe(false);
  });
});

describe("checkGameScore", () => {
  it("accepts a two-set win and derives the winner when none was sent", () => {
    expect(checkGameScore(sets([21, 10], [21, 15]))).toEqual({ errors: [], winner: 1 });
    expect(checkGameScore({ ...sets([10, 21], [19, 21]), winner: 0 })).toEqual({
      errors: [],
      winner: 2,
    });
    expect(checkGameScore({ ...sets([10, 21], [19, 21]), winner: null })).toEqual({
      errors: [],
      winner: 2,
    });
  });

  it("accepts a three-set win and takes the winner of the third set", () => {
    expect(checkGameScore({ ...sets([21, 10], [10, 21], [21, 19]), winner: 1 })).toEqual({
      errors: [],
      winner: 1,
    });
    expect(checkGameScore(sets([21, 10], [10, 21], [28, 30]))).toEqual({ errors: [], winner: 2 });
  });

  it("accepts a game that was not played yet", () => {
    expect(checkGameScore({ ...sets(), winner: 0 })).toEqual({ errors: [], winner: 0 });
    expect(checkGameScore({ ...sets(), winner: null })).toEqual({ errors: [], winner: null });
    expect(checkGameScore({})).toEqual({ errors: [], winner: undefined });
  });

  it("refuses an impossible set score and names the set", () => {
    expect(checkGameScore(sets([21, 20], [21, 10])).errors).toEqual([
      { reason: "set-score", set: 1 },
    ]);
    expect(checkGameScore(sets([21, 10], [23, 20])).errors).toEqual([
      { reason: "set-score", set: 2 },
    ]);
    expect(checkGameScore(sets([21, 10], [10, 21], [31, 29])).errors).toEqual([
      { reason: "set-score", set: 3 },
    ]);
    expect(checkGameScore(sets([30, 27], [15, 10])).errors).toEqual([
      { reason: "set-score", set: 1 },
      { reason: "set-score", set: 2 },
    ]);
  });

  it("refuses a game with only one played set (C800 7.1)", () => {
    expect(checkGameScore(sets([21, 10])).errors).toEqual([{ reason: "single-set" }]);
  });

  it("refuses a third set after one side won the first two (C800 7.1)", () => {
    expect(checkGameScore(sets([21, 10], [21, 15], [21, 12])).errors).toEqual([
      { reason: "third-set-after-two-nil", set: 3 },
    ]);
  });

  it("refuses a later set without the earlier one", () => {
    expect(checkGameScore(sets([0, 0], [21, 10], [21, 15])).errors).toEqual([
      { reason: "set-missing", set: 1 },
    ]);
  });

  it("refuses a winner that contradicts the sets", () => {
    expect(checkGameScore({ ...sets([21, 10], [21, 15]), winner: 2 }).errors).toEqual([
      { reason: "winner-mismatch" },
    ]);
    expect(checkGameScore({ ...sets([21, 10], [10, 21], [19, 21]), winner: 1 }).errors).toEqual([
      { reason: "winner-mismatch" },
    ]);
    expect(checkGameScore({ ...sets(), winner: 1 }).errors).toEqual([
      { reason: "winner-mismatch" },
    ]);
  });

  it("refuses a one-all game without a third set, with or without a winner (C800 7.1)", () => {
    expect(checkGameScore({ ...sets([21, 10], [10, 21]), winner: 0 }).errors).toEqual([
      { reason: "match-undecided" },
    ]);
    expect(checkGameScore({ ...sets([21, 10], [10, 21]), winner: 1 }).errors).toEqual([
      { reason: "match-undecided" },
    ]);
  });

  it.each([
    WINNER_STATUS.HOME_TEAM_FORFEIT,
    WINNER_STATUS.AWAY_TEAM_FORFEIT,
    WINNER_STATUS.HOME_TEAM_PLAYER_ABSENT,
    WINNER_STATUS.AWAY_TEAM_PLAYER_ABSENT,
    WINNER_STATUS.NO_PLAYERS_PRESENT,
    WINNER_STATUS.GAME_STOPPED,
    WINNER_STATUS.HOME_TEAM_DISQUALIFIED,
    WINNER_STATUS.AWAY_TEAM_DISQUALIFIED,
  ])("skips the checks for the special winner code %i", (winner) => {
    expect(checkGameScore({ ...sets([15, 10]), winner })).toEqual({ errors: [], winner });
  });

  it.each([
    GameStatus.WALKOVER,
    GameStatus.RETIREMENT,
    GameStatus.DISQUALIFIED,
    GameStatus.NO_MATCH,
  ])("skips the checks for a game with status %s", (status) => {
    expect(checkGameScore({ ...sets([21, 15], [15, 10]), winner: 1, status })).toEqual({
      errors: [],
      winner: 1,
    });
  });

  it("refuses a set score below 0 or above 30, also with a special code or status", () => {
    expect(
      checkGameScore({ ...sets([31, 0]), winner: WINNER_STATUS.HOME_TEAM_FORFEIT }).errors
    ).toEqual([{ reason: "set-score", set: 1 }]);
    expect(
      checkGameScore({ ...sets([21, 15], [-1, 10]), winner: 1, status: GameStatus.RETIREMENT })
        .errors
    ).toEqual([{ reason: "set-score", set: 2 }]);
  });

  it("checks a game with status NORMAL", () => {
    expect(
      checkGameScore({ ...sets([21, 10]), winner: 1, status: GameStatus.NORMAL }).errors
    ).toEqual([{ reason: "single-set" }]);
  });
});

describe("assertValidGameScore", () => {
  it("returns the winner to store", () => {
    expect(assertValidGameScore(sets([21, 19], [22, 20]))).toBe(1);
  });

  it("throws VALIDATION_FAILED with the reasons", () => {
    const error = (() => {
      try {
        assertValidGameScore({ ...sets([21, 20], [21, 10]), winner: 1 });
      } catch (e) {
        return e;
      }
      return null;
    })();

    expect(error).toBeInstanceOf(GraphQLError);
    expect((error as GraphQLError).extensions).toEqual({
      code: ErrorCode.VALIDATION_FAILED,
      issue: "game-score",
      errors: [{ reason: "set-score", set: 1 }],
    });
  });
});
