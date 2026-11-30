import { Game } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { reverseMapWinnerValue } from "../../../utils/mapWinnerValues";
import { headerForGameOrder } from "./gameRows";
import { ExistingMatchRow, isFilledMatchRow } from "./readExistingResult";

export interface PresentGame {
  game: Game;
  row: ExistingMatchRow;
}

export type ExistingResultClassification =
  | { kind: "empty" }
  | { kind: "team_result_only" }
  | { kind: "matches_badman"; present: PresentGame[]; missing: Game[] }
  | { kind: "conflict"; conflict: ExistingMatchRow; reason: string };

/** Form player slots per side: t1p1, t1p2 for team 1 and t2p1, t2p2 for team 2. */
const SIDE_SLOTS = { 1: [0, 1], 2: [2, 3] } as const;

type SetValue =
  | { kind: "empty" }
  | { kind: "score"; team1: number; team2: number }
  | { kind: "invalid" };

/** Whole-token match, so memberId 5012 does not match a label for 50123. */
function showsMemberId(text: string, memberId: string): boolean {
  return text.split(/[^\p{L}\p{N}]+/u).includes(memberId);
}

function isSelected(value: string | undefined): boolean {
  return value != null && value !== "" && value !== "0";
}

function formSet(value: string | undefined): SetValue {
  const text = (value ?? "").trim();
  if (text === "") return { kind: "empty" };
  const match = /^(\d+)\s*-\s*(\d+)$/.exec(text);
  if (!match) return { kind: "invalid" };
  return { kind: "score", team1: Number(match[1]), team2: Number(match[2]) };
}

function badmanSet(team1: number | null | undefined, team2: number | null | undefined): SetValue {
  if (team1 == null && team2 == null) return { kind: "empty" };
  if (team1 === 0 && team2 === 0) return { kind: "empty" };
  // A half-filled set is never entered by the push, so it cannot match anything on the form.
  if (team1 == null || team2 == null) return { kind: "invalid" };
  return { kind: "score", team1, team2 };
}

function sameSet(a: SetValue, b: SetValue): boolean {
  if (a.kind === "invalid" || b.kind === "invalid") return false;
  if (a.kind === "empty" || b.kind === "empty") return a.kind === b.kind;
  return a.team1 === b.team1 && a.team2 === b.team2;
}

/** Why the players of one side differ, or null when they are the same set of members. */
function sideDifference(row: ExistingMatchRow, game: Game, team: 1 | 2): string | null {
  const labels = SIDE_SLOTS[team]
    .filter((slot) => isSelected(row.players[slot]))
    .map((slot) => (row.playerLabels?.[slot] ?? "").trim());

  const badman = (game.players ?? []).filter((p) => p.GamePlayerMembership?.team === team);
  const memberIds = badman.map((p) => p.memberId);
  if (memberIds.some((id) => !id)) {
    return `a Badman player on team ${team} has no memberId`;
  }
  const ids = memberIds as string[];
  if (new Set(ids).size !== ids.length) {
    return `team ${team} has the same Badman player twice`;
  }
  if (labels.length !== ids.length) {
    return `team ${team} has ${labels.length} players on the form and ${ids.length} in Badman`;
  }

  const matched = new Set<string>();
  for (const text of labels) {
    const shown = ids.filter((id) => showsMemberId(text, id));
    if (shown.length !== 1 || matched.has(shown[0])) {
      return `player "${text}" on team ${team} is not one of Badman's players ${ids.join(", ")}`;
    }
    matched.add(shown[0]);
  }
  return null;
}

/** Why a filled row differs from the Badman game of its order, or null when they are equal. */
function rowDifference(row: ExistingMatchRow, game: Game): string | null {
  const playerDifference = sideDifference(row, game, 1) ?? sideDifference(row, game, 2);
  if (playerDifference) return playerDifference;

  const badmanSets = [
    badmanSet(game.set1Team1, game.set1Team2),
    badmanSet(game.set2Team1, game.set2Team2),
    badmanSet(game.set3Team1, game.set3Team2),
  ];
  const formSets = [0, 1, 2].map((i) => formSet(row.sets?.[i]));
  for (let i = 0; i < 3; i++) {
    if (!sameSet(formSets[i], badmanSets[i])) {
      return `set ${i + 1} is "${row.sets?.[i] ?? ""}" on the form and differs in Badman`;
    }
  }

  // With set scores the winner follows from them; only a result without any set is a walkover-type
  // result where the winner field carries the outcome.
  const anySet = [...formSets, ...badmanSets].some((set) => set.kind !== "empty");
  if (!anySet) {
    const text = (row.winner ?? "").trim();
    const formWinner = text === "" ? 0 : Number(text);
    const badmanWinner = game.winner ?? 0;
    if (
      !Number.isInteger(formWinner) ||
      (formWinner !== badmanWinner && reverseMapWinnerValue(formWinner) !== badmanWinner)
    ) {
      return `winner is "${row.winner}" on the form and ${badmanWinner} in Badman`;
    }
  }
  return null;
}

/**
 * Decides what an existing result on the form means for a push. Every filled row is compared
 * only with the played Badman game whose order belongs on that row; anything that is not exactly
 * Badman's own game on its own row is a conflict.
 *
 * @param rows every game row on the form, filled or not
 * @param games the encounter's played games
 */
export function classifyExistingResult(
  rows: ExistingMatchRow[],
  resultEntered: string | null,
  games: Game[],
  teamType: SubEventTypeEnum | undefined
): ExistingResultClassification {
  const filled = rows.filter(isFilledMatchRow);
  if (filled.length === 0) {
    return resultEntered ? { kind: "team_result_only" } : { kind: "empty" };
  }

  const headerOf = (game: Game) =>
    teamType && game.order != null ? headerForGameOrder(teamType, game.order) : null;
  const rowsWithHeader = (header: string) => rows.filter((r) => r.header === header).length;

  const present: PresentGame[] = [];
  for (const row of filled) {
    const conflict = (reason: string): ExistingResultClassification => ({
      kind: "conflict",
      conflict: row,
      reason: `row ${row.header || "(no header)"}: ${reason}`,
    });

    if (!row.header || rowsWithHeader(row.header) !== 1) {
      return conflict("header is not unique on the form");
    }
    const candidates = games.filter((game) => headerOf(game) === row.header);
    if (candidates.length === 0) {
      return conflict("no played Badman game belongs on this row");
    }
    if (candidates.length > 1) {
      return conflict("more than one played Badman game belongs on this row");
    }
    const [game] = candidates;
    const difference = rowDifference(row, game);
    if (difference) {
      return conflict(difference);
    }
    present.push({ game, row });
  }

  const presentGames = new Set(present.map(({ game }) => game));
  const missing = games.filter((game) => !presentGames.has(game));

  for (const game of missing) {
    const header = headerOf(game);
    if (header && rowsWithHeader(header) > 1) {
      const [first] = rows.filter((r) => r.header === header);
      return {
        kind: "conflict",
        conflict: first,
        reason: `row ${header}: header is not unique on the form`,
      };
    }
  }

  return { kind: "matches_badman", present, missing };
}
