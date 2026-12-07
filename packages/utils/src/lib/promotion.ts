import { LevelType } from "./enums";

/**
 * Whether the team in `position` (1 = first) of a series of `size` teams
 * rises or falls (C320 art. 31§2-§4). The commission sets `risers` and
 * `fallers` per series (Badminton Vlaanderen, BAD-403, S2-V11); a missing
 * count means none. A team is never both; in a series too small for both
 * counts, rising wins.
 */
export function promotionFlags(
  position: number,
  size: number,
  risers?: number | null,
  fallers?: number | null
): { riser: boolean; faller: boolean } {
  const riser = position <= (risers ?? 0);
  const faller = !riser && position > size - (fallers ?? 0);
  return { riser, faller };
}

const competitionOrder: Record<LevelType, number> = {
  [LevelType.NATIONAL]: 1,
  [LevelType.LIGA]: 2,
  [LevelType.PROV]: 3,
};

/**
 * A division: its competition (national, Liga or provincial), its level
 * (1 = the highest division of that competition) and the level of the lowest
 * division of that competition for the same kind of team.
 */
export interface DivisionPosition {
  type: LevelType;
  level: number;
  lowestLevel: number;
}

/**
 * How many divisions a team moves from `from` to `to`: positive is up,
 * negative is down (C320 art. 31). Within one competition that is the
 * difference in level. Between competitions the highest division of the lower
 * competition (1e provinciale) sits directly below the lowest division of the
 * higher one (Liga). A competition skipped in between counts as one
 * division, so the result is then a lower bound.
 */
export function divisionsMoved(from: DivisionPosition, to: DivisionPosition): number {
  const gap = competitionOrder[from.type] - competitionOrder[to.type];
  if (gap === 0) return from.level - to.level;
  const skipped = Math.abs(gap) - 1;
  if (gap > 0) {
    // up: to the top of `from`, one step, then up from the bottom of `to`
    return from.level - 1 + 1 + skipped + (to.lowestLevel - to.level);
  }
  return -(from.lowestLevel - from.level + 1 + skipped + (to.level - 1));
}
