import { assertSeason, CalendarDate, calendarDate, Season, toCalendarDate } from "./calendar";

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
