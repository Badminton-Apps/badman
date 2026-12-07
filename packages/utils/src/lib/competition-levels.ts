import type { DisciplineLevels, RankingLevels } from "./enrollment-index";

/** The ranking system values the competition levels depend on. */
export interface CompetitionLevelSystem {
  amountOfLevels?: number | null;
  maxDiffLevels?: number | null;
}

/**
 * A player's levels for the competition from a ranking place (BAD-408), the
 * one rule for every competition level Badman derives from a publication:
 *
 * - Without a ranking, a player has the lowest level, 12, in every discipline
 *   (C700 art. 707.3; Badminton Vlaanderen, S2-V2 and S3-V18).
 * - At most two levels between a player's disciplines (C700 art. 712; S3-V17):
 *   no discipline is weaker than the best one plus two. A discipline missing
 *   from the publication gets that bound (S3-V3).
 * - Never weaker than the lowest level. 0 or a negative level counts as
 *   missing.
 *
 * The ranking system's `amountOfLevels` and `maxDiffLevels` apply when set;
 * otherwise 12 and 2. Does not change `place`.
 */
export function competitionLevels(
  place: RankingLevels | null | undefined,
  system: CompetitionLevelSystem = {}
): DisciplineLevels {
  const lowest = system.amountOfLevels || 12;
  const maxDiff = system.maxDiffLevels || 2;
  const known = [place?.single, place?.double, place?.mix].filter(
    (level): level is number => typeof level === "number" && level > 0
  );
  if (known.length === 0) {
    return { single: lowest, double: lowest, mix: lowest };
  }
  const bound = Math.min(Math.min(...known) + maxDiff, lowest);
  const level = (value: number | null | undefined) =>
    typeof value === "number" && value > 0 ? Math.min(value, bound) : bound;
  return { single: level(place?.single), double: level(place?.double), mix: level(place?.mix) };
}
