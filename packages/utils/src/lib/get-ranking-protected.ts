import { competitionLevels } from "./competition-levels";

/**
 * Sets the competition levels (`competitionLevels`, BAD-408) on `ranking` and
 * returns it: 12 without a ranking, best level plus two for a missing
 * discipline, at most `maxDiffLevels` (2) between disciplines (C700 art.
 * 707.3 and 712). Changes the object it gets; use `competitionLevels` for a
 * new one. A system without `amountOfLevels` or `maxDiffLevels` uses 12 and 2.
 */
export function getRankingProtected<
  T extends {
    single?: number | null;
    double?: number | null;
    mix?: number | null;
  },
  S extends Partial<{
    amountOfLevels?: number;
    maxDiffLevels?: number;
  }>,
>(ranking: T, system: S): T {
  const target = ranking ?? ({} as T);
  return Object.assign(target, competitionLevels(target, system));
}
