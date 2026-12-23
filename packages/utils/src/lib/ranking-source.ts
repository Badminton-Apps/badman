import { RankingSystems } from "./enums/rankingsSystemsType.enum";

/**
 * Whether a ranking system holds the federation's rankings, copied from the
 * publications on toernooi.nl by the ranking sync (type VISUAL). Those
 * publications are the only source of truth (Badminton Vlaanderen, BAD-405,
 * S3-V1/V2): Badman's own ranking calculation never writes into such a
 * system. It may still run on a system of its own, for simulations.
 */
export function isFederationRankingSystem(
  system: { rankingSystem?: RankingSystems | string | null } | null | undefined
): boolean {
  return system?.rankingSystem === RankingSystems.VISUAL;
}
