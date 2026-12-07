import { DisciplineLevels, enrollmentLevels, enrollmentRankingDate, Season } from "@badman/utils";
import { Transaction } from "sequelize";
import { findLatestRankingPlaces, LatestRankingPlace } from "./latest-ranking-places";

export interface FindEnrollmentRankingPlacesOptions {
  playerIds: string[];
  systemId: string;
  season: Season;
  transaction?: Transaction;
}

/**
 * The ranking place each player had at the enrollment ranking date of a season
 * (C320 art. 51§1, BAD-401): the newest update publication up to and including
 * `enrollmentRankingDate` (7 May). Levels only change at an update publication.
 * Players without one are absent; `findEnrollmentLevels` adds the fallback.
 */
export function findEnrollmentRankingPlaces(
  options: FindEnrollmentRankingPlacesOptions
): Promise<Map<string, LatestRankingPlace>> {
  const { playerIds, systemId, season, transaction } = options;
  return findLatestRankingPlaces({
    playerIds,
    systemId,
    onOrBefore: enrollmentRankingDate(season),
    updatePossibleOnly: true,
    transaction,
  });
}

export interface FindEnrollmentLevelsOptions {
  playerIds: string[];
  systemId: string;
  season: Season;
  /** The ranking system's number of levels; the lowest level is the fallback. */
  amountOfLevels?: number;
  transaction?: Transaction;
}

/**
 * The enrollment levels of players for a season (C320 art. 51§1, BAD-401):
 * the newest update publication up to and including `enrollmentRankingDate`
 * (7 May), with the C700 fallback for a missing discipline or a player without
 * a ranking (`enrollmentLevels`). Every requested player is in the map.
 *
 * The sync of entries uses it. The team index and the line-up export use
 * `findEnrollmentRankingPlaces` with the same fallback, so all three take the
 * same levels.
 */
export async function findEnrollmentLevels(
  options: FindEnrollmentLevelsOptions
): Promise<Map<string, DisciplineLevels>> {
  const { systemId, season, amountOfLevels = 12, transaction } = options;
  const playerIds = [...new Set(options.playerIds)];
  if (playerIds.length === 0) {
    return new Map();
  }

  const places = await findEnrollmentRankingPlaces({ playerIds, systemId, season, transaction });

  return new Map(playerIds.map((id) => [id, enrollmentLevels(places.get(id), amountOfLevels)]));
}
