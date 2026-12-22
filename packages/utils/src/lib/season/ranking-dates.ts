import {
  assertSeason,
  CalendarDate,
  calendarDate,
  resolveCalendarDate,
  Season,
  toCalendarDate,
} from "./calendar";
import { hasEncounterStarted } from "./encounter-start";

/**
 * Ranking reference dates, one named function per concept (spec 039, US3).
 * They return calendar dates; `findLatestRankingPlaces` in
 * @badman/backend-database turns them into a query.
 */

/**
 * The reference date of the enrollment ranking: the newest update publication
 * (evaluation) up to and including 7 May of `season`.
 *
 * C320 art. 51§1 takes the May ranking. Badminton Vlaanderen (BAD-401): that is
 * the evaluation of the first Monday of May, and 7 May covers every date it can
 * fall on. Levels only change at an update publication (C700 art. 713), so look
 * it up with `updatePossibleOnly` (see `findEnrollmentLevels`).
 */
export function enrollmentRankingDate(season: Season): CalendarDate {
  assertSeason(season);
  return calendarDate(season, 5, 7);
}

/**
 * The reference date of the ranking that orders a line-up's players: the
 * playing date of the encounter (C320 art. 51§2, 55§1). Badminton Vlaanderen
 * (BAD-407, A4): the ranking on the playing date counts, also when the
 * encounter is validated later and a player has gone up since. Any
 * publication counts, not only an evaluation. Without an encounter, today.
 *
 * Who may play in a team at all (not too strong for the division) follows the
 * May ranking, `enrollmentRankingDate`.
 */
export function lineUpOrderRankingDate(
  encounterDate?: Date | string | null,
  now: Date = new Date()
): CalendarDate {
  return toCalendarDate(encounterDate ? new Date(encounterDate) : now);
}

/**
 * The reference date of the ranking that orders a saved line-up, once the
 * encounter's planned start has passed: the date the line-up was last checked
 * against before the start (`Assembly.rankingDate`, BAD-494), or the
 * encounter's current playing date when that is earlier.
 *
 * C320 art. 72§3: an encounter finished on a later date keeps the forms of its
 * original date. Badminton Vlaanderen (BAD-456): it keeps the ranking of the
 * original date too, whatever date the encounter shows afterwards. An
 * encounter moved in advance uses the ranking of its new date, also when its
 * line-up was not saved again: the earlier date wins.
 *
 * Before the start, and for a line-up without a stored date, this is
 * `lineUpOrderRankingDate` of the encounter's date. A new ranking counts from
 * its publication day, also on the evening of an evaluation and for a rise
 * through bonus points between two evaluations (C700 art. 713§5; Badminton
 * Vlaanderen, BAD-456).
 */
export function savedLineUpOrderRankingDate(
  encounterDate: Date | string | null | undefined,
  keptRankingDate: CalendarDate | string | null | undefined,
  now: Date = new Date()
): CalendarDate {
  const playingDate = lineUpOrderRankingDate(encounterDate, now);
  if (!keptRankingDate || !hasEncounterStarted({ date: encounterDate }, now)) {
    return playingDate;
  }
  // Checks that the stored value is a real calendar date (DATEONLY comes back as a string).
  const kept = resolveCalendarDate(keptRankingDate as CalendarDate);
  // yyyy-MM-dd strings compare in date order.
  return kept < playingDate ? kept : playingDate;
}
