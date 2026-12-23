import { WINNER_STATUS } from "@badman/backend-database";
import { GameStatus } from "@badman/utils";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../utils/error-codes";

/**
 * The score checks for a game entered through the API (BAD-458), from C800
 * art. 7 and Badminton Vlaanderen's answers S4-V13b and S4-V13c. Results that
 * the sync reads from toernooi.nl are not checked: toernooi.nl is the
 * official record. See docs/result-entry-rules.md, "Score checks".
 */

export type GameScoreReason =
  | "set-score"
  | "set-missing"
  | "single-set"
  | "third-set-after-two-nil"
  | "match-undecided"
  | "winner-mismatch";

export interface GameScoreError {
  reason: GameScoreReason;
  set?: 1 | 2 | 3;
}

export interface GameScore {
  set1Team1?: number | null;
  set1Team2?: number | null;
  set2Team1?: number | null;
  set2Team2?: number | null;
  set3Team1?: number | null;
  set3Team2?: number | null;
  winner?: number | null;
  status?: GameStatus | null;
}

/** Winner codes for a game decided by the sets: no result yet, home win, away win. */
const SET_DECIDED_WINNERS: readonly number[] = [
  WINNER_STATUS.NOT_YET_PLAYED,
  WINNER_STATUS.HOME_TEAM_WIN,
  WINNER_STATUS.AWAY_TEAM_WIN,
];

/**
 * Forfeit, absence, no players, stopped (retirement) and disqualification:
 * the sets need not be a finished game, so the checks are skipped.
 */
export function isSpecialWinner(winner: number | null | undefined): boolean {
  return winner != null && !SET_DECIDED_WINNERS.includes(winner);
}

/** A game whose status says it did not end normally (walkover, retirement, ...). */
function isSpecialStatus(status: GameStatus | null | undefined): boolean {
  return status != null && status !== GameStatus.NORMAL;
}

/**
 * Whether one set's score is possible (C800 7.2 to 7.5). 0-0 is a set that
 * was not played.
 */
export function checkSetScore(team1: number, team2: number): boolean {
  if (team1 < 0 || team2 < 0) return false;
  if (team1 === 0 && team2 === 0) return true;

  const high = Math.max(team1, team2);
  const low = Math.min(team1, team2);

  if (high > 30 || high < 21) return false;
  if (high === 21) return low <= 19;
  if (high === 30) return low === 28 || low === 29;
  return low === high - 2;
}

/**
 * Checks a game's score and returns the winner to store: the winner the sets
 * decide when none was sent, otherwise the winner that was sent.
 */
export function checkGameScore(game: GameScore): {
  errors: GameScoreError[];
  winner: number | null | undefined;
} {
  const scores = [
    [game.set1Team1 ?? 0, game.set1Team2 ?? 0],
    [game.set2Team1 ?? 0, game.set2Team2 ?? 0],
    [game.set3Team1 ?? 0, game.set3Team2 ?? 0],
  ] as const;
  const setNumber = (index: number) => (index + 1) as 1 | 2 | 3;

  if (isSpecialWinner(game.winner) || isSpecialStatus(game.status)) {
    // A forfeit, retirement or stopped game need not be a finished game, but
    // no set score is ever below 0 or above 30 (C800 7.5).
    const outOfRange = scores.flatMap(([team1, team2], index) =>
      [team1, team2].some((score) => score < 0 || score > 30)
        ? [{ reason: "set-score" as const, set: setNumber(index) }]
        : []
    );
    return { errors: outOfRange, winner: game.winner };
  }

  const errors: GameScoreError[] = [];
  scores.forEach(([team1, team2], index) => {
    if (!checkSetScore(team1, team2)) errors.push({ reason: "set-score", set: setNumber(index) });
  });

  const played = scores.map(([team1, team2]) => team1 !== 0 || team2 !== 0);
  const lastPlayed = played.lastIndexOf(true);
  const missing = played.findIndex((isPlayed, index) => !isPlayed && index < lastPlayed);
  if (missing !== -1) {
    errors.push({ reason: "set-missing", set: setNumber(missing) });
  }

  const playedCount = played.filter(Boolean).length;
  if (playedCount === 1) errors.push({ reason: "single-set" });

  const setWinner = ([team1, team2]: readonly [number, number]) => (team1 > team2 ? 1 : 2);
  if (playedCount === 3 && setWinner(scores[0]) === setWinner(scores[1])) {
    errors.push({ reason: "third-set-after-two-nil", set: 3 });
  }
  // One set each and no third set: the match has no winner (C800 7.1). A
  // stopped match carries a special winner code and is not checked.
  if (
    playedCount === 2 &&
    played[0] &&
    played[1] &&
    setWinner(scores[0]) !== setWinner(scores[1])
  ) {
    errors.push({ reason: "match-undecided" });
  }

  if (errors.length > 0) return { errors, winner: game.winner };

  // Two sets to one side, or the third set after one set each.
  let decided: number | null = null;
  if (playedCount === 2 && setWinner(scores[0]) === setWinner(scores[1])) {
    decided = setWinner(scores[0]);
  } else if (playedCount === 3) {
    decided = setWinner(scores[2]);
  }

  const sent = game.winner;
  const sentWinner = sent != null && sent !== WINNER_STATUS.NOT_YET_PLAYED;
  if (sentWinner && sent !== decided) {
    return { errors: [{ reason: "winner-mismatch" }], winner: sent };
  }

  return { errors: [], winner: decided ?? sent };
}

/** Throws `VALIDATION_FAILED` for an impossible score, otherwise returns the winner to store. */
export function assertValidGameScore(game: GameScore): number | null | undefined {
  const { errors, winner } = checkGameScore(game);
  if (errors.length === 0) return winner;

  throw new GraphQLError(
    `The game score is not possible: ${errors.map((e) => (e.set ? `${e.reason} (set ${e.set})` : e.reason)).join(", ")}`,
    {
      extensions: {
        code: ErrorCode.VALIDATION_FAILED,
        issue: "game-score",
        errors,
      },
    }
  );
}
