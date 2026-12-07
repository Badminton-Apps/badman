import { SubEventTypeEnum } from "@badman/utils";

export interface IndexCalculationPlayerInput {
  /** UUID of the player */
  id: string;
}

export interface IndexCalculationInput {
  /** Caller-supplied correlation key (typically the team UUID) */
  key: string;
  /**
   * Team type — drives the canonical formula branch (non-MX vs MX).
   * Optional only when `subEventCompetitionId` is provided; the service then
   * derives the type from `SubEventCompetition.eventType`.
   */
  type?: SubEventTypeEnum;
  /**
   * Season year. Optional only when `subEventCompetitionId` is provided; the
   * service then derives the season from the linked `EventCompetition`.
   */
  season?: number;
  /**
   * Optional ranking system override. When omitted, the primary system is used.
   * Mirrors the validator, which honors a caller-supplied `systemId` and falls
   * back to primary.
   */
  systemId?: string;
  /**
   * Optional sub-event competition UUID. Used to derive `type` and/or `season`
   * when the caller does not supply them. Does NOT influence the ranking-date
   * cutoff — that is always the enrollment ranking of the season (7 May).
   */
  subEventCompetitionId?: string;
  /** Player inputs. Empty array is valid — the index is then `null`. */
  players: IndexCalculationPlayerInput[];
}

export interface IndexCalculationContributingPlayer {
  id: string;
  /** Null when the player exists in DB but has no gender recorded. */
  gender: "M" | "F" | null | undefined;
  /** After default-fill */
  single: number;
  /** After default-fill */
  double: number;
  /** After default-fill */
  mix: number;
}

export interface IndexCalculationSuccess {
  readonly _tag: "success";
  /** Matches the input key for correlation */
  key: string;
  /**
   * Team index of the base players (lower = stronger). `null` until the team
   * has four base players, two men and two women for a mixed team (BAD-401).
   */
  index: number | null;
  /** The best-N subset used in the sum */
  contributingPlayers: IndexCalculationContributingPlayer[];
  /** 0..4 — base players still missing for an index */
  missingPlayerCount: number;
  /**
   * Fully resolved per-player components (including non-contributing players).
   * Used by the entry-model hook to write back to meta.competition.players.
   * @internal Not exposed on the GraphQL surface.
   */
  resolvedPlayers: IndexCalculationContributingPlayer[];
}

export type IndexCalculationErrorCode =
  | "PLAYER_NOT_FOUND"
  | "RANKING_SYSTEM_NOT_FOUND"
  | "SUB_EVENT_NOT_FOUND"
  | "MISSING_TYPE_OR_SEASON"
  | "RANKING_FETCH_FAILED"
  | "INTERNAL_ERROR";

export interface IndexCalculationFailure {
  readonly _tag: "failure";
  /** Matches the input key for correlation */
  key: string;
  error: {
    code: IndexCalculationErrorCode;
    message: string;
    /** Populated when code === 'PLAYER_NOT_FOUND' */
    playerIds?: string[];
  };
}

export type IndexCalculationResult = IndexCalculationSuccess | IndexCalculationFailure;

export const isSuccess = (r: IndexCalculationResult): r is IndexCalculationSuccess =>
  r._tag === "success";

export const isFailure = (r: IndexCalculationResult): r is IndexCalculationFailure =>
  r._tag === "failure";
