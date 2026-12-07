import { SubEventTypeEnum } from "./enums";
import { getBestPlayers, IndexPlayer } from "./get-index";

/** A player's levels as stored on a ranking place; any of them can be missing. */
export interface RankingLevels {
  single?: number | null;
  double?: number | null;
  mix?: number | null;
}

/** A player's level in each discipline. */
export interface DisciplineLevels {
  single: number;
  double: number;
  mix: number;
}

/**
 * The enrollment levels of a player from the ranking place found for the
 * enrollment ranking date (C320 art. 51§1):
 *
 * - Without a ranking, a player has the lowest level in every discipline
 *   (C700 art. 707.3: a new player starts at 12).
 * - A missing discipline gets the player's best level plus two, never weaker
 *   than the lowest level (C700 art. 712: at most two levels between a
 *   player's disciplines).
 */
export function enrollmentLevels(
  place: RankingLevels | null | undefined,
  amountOfLevels = 12
): DisciplineLevels {
  const known = [place?.single, place?.double, place?.mix].filter(
    (level): level is number => typeof level === "number"
  );
  if (known.length === 0) {
    return { single: amountOfLevels, double: amountOfLevels, mix: amountOfLevels };
  }
  const fallback = Math.min(Math.min(...known) + 2, amountOfLevels);
  return {
    single: place?.single ?? fallback,
    double: place?.double ?? fallback,
    mix: place?.mix ?? fallback,
  };
}

/**
 * Where a level stored for a base player on an entry comes from (BAD-401):
 *
 * - `ranking`: the enrollment ranking. Refreshed from it on every
 *   recalculation, so levels stored before the May evaluation was synced
 *   still move to it.
 * - `correction`: set by Badminton Vlaanderen (question S2-V18). Kept.
 * - missing: stored before BAD-401, or through a path that does not know.
 *   Kept, like a correction.
 */
export type LevelSource = "ranking" | "correction";

export type Discipline = "single" | "double" | "mix";

export const DISCIPLINES: readonly Discipline[] = ["single", "double", "mix"];

/** The source of each stored level. */
export type LevelSources = Partial<Record<Discipline, LevelSource>>;

/** Levels stored for a base player on an entry. */
export interface StoredLevels extends RankingLevels {
  levelSource?: LevelSources;
}

/**
 * The levels to store for a base player (BAD-401), per discipline: a level
 * from the ranking is refreshed from the enrollment ranking; another stored
 * level (a correction, or one stored before BAD-401) stays. A missing level,
 * -1 (the placeholder that forces a recalculation) or a level outside
 * 1..`amountOfLevels` takes the enrollment level, with the source `ranking`.
 */
export function keepStoredLevels(
  stored: StoredLevels | null | undefined,
  enrollment: DisciplineLevels,
  amountOfLevels = 12
): DisciplineLevels & { levelSource: LevelSources } {
  const levels = { ...enrollment };
  const levelSource: LevelSources = {};
  for (const d of DISCIPLINES) {
    const level = stored?.[d];
    const source = stored?.levelSource?.[d];
    const valid = typeof level === "number" && level > 0 && level <= amountOfLevels;
    if (stored && valid && source !== "ranking") {
      levels[d] = level;
      if (source) levelSource[d] = source;
    } else {
      levelSource[d] = "ranking";
    }
  }
  return { ...levels, levelSource };
}

/**
 * The sources after a correction (BAD-401): a discipline whose level changed
 * becomes a `correction`; the others keep their source, so saving without a
 * change freezes nothing.
 */
export function correctedLevelSources(
  stored: StoredLevels,
  corrected: RankingLevels
): LevelSources {
  const levelSource: LevelSources = { ...stored.levelSource };
  for (const d of DISCIPLINES) {
    const level = corrected[d];
    if (typeof level === "number" && level > 0 && level !== stored[d]) {
      levelSource[d] = "correction";
    }
  }
  return levelSource;
}

/** A stored base player: an id, a gender and the levels stored for it. */
export interface StoredBasePlayer extends StoredLevels {
  id?: string;
  gender?: "M" | "F" | null;
}

/**
 * Fills the base players of an entry from the enrollment ranking with
 * `keepStoredLevels`, and calculates the team index over the result
 * (`baseTeamIndex`). A player without enrollment levels (not resolved) keeps
 * what it has; only players with levels in every discipline count for the
 * index. The order of `players` is kept.
 */
export function mergeBaseLevels<T extends StoredBasePlayer>(
  type: SubEventTypeEnum,
  players: T[],
  enrollment: Map<string, DisciplineLevels & { gender?: "M" | "F" | null }>,
  amountOfLevels = 12
): { players: T[]; teamIndex: number | null } {
  const merged = players.map((p) => {
    const levels = p.id ? enrollment.get(p.id) : undefined;
    if (!levels) return p;
    const { gender, ...disciplines } = levels;
    return {
      ...p,
      gender: p.gender ?? gender ?? undefined,
      ...keepStoredLevels(p, disciplines, amountOfLevels),
    };
  });
  const complete = merged.flatMap((p) =>
    [p.single, p.double, p.mix].every((l) => typeof l === "number" && l > 0)
      ? [{ ...(p as T & DisciplineLevels), gender: p.gender ?? null }]
      : []
  );
  return { players: merged, teamIndex: baseTeamIndex(type, complete) };
}

/** A base player with enrollment levels; mixed teams need the gender. */
export interface BasePlayerLevels extends DisciplineLevels {
  id?: string;
  gender?: "M" | "F" | null;
}

/**
 * The team index of the base players (C320 art. 51§4): the sum of the
 * sum indexes (art. 51§3) of the four base players. A men's or women's team
 * counts single and double, a mixed team single, double and mixed doubles of
 * two men and two women (art. 50§2).
 *
 * `null` while the team does not have those four base players: Badminton
 * Vlaanderen requires them and only calculates the index once they are given
 * (BAD-401). With more base players, the strongest four count.
 */
export function baseTeamIndex(type: SubEventTypeEnum, players: BasePlayerLevels[]): number | null {
  const best = basePlayersInIndex(type, players);
  if (!best) return null;
  return best.reduce(
    (sum, p) => sum + p.single + p.double + (type === SubEventTypeEnum.MX ? p.mix : 0),
    0
  );
}

/**
 * The four base players that make up the team index, or `null` while the team
 * does not have them. See `baseTeamIndex`.
 */
export function basePlayersInIndex<T extends BasePlayerLevels>(
  type: SubEventTypeEnum,
  players: T[]
): T[] | null {
  // getBestPlayers sorts in place; keep the caller's order. A player without
  // a gender falls out of both halves of a mixed team.
  const best = getBestPlayers(type, [...players] as Partial<IndexPlayer>[]) as unknown as T[];
  return best.length === 4 ? best : null;
}
