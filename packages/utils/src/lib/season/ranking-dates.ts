import { assertSeason, CalendarDate, CalendarRange, calendarDate, Season } from "./calendar";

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

/** The event fields the line-up window is configured with. */
export interface LineUpRankingSetting {
  season: Season;
  usedRankingUnit?: "months" | "weeks" | "days";
  usedRankingAmount?: number;
}

/**
 * The calendar month whose newest update publication the line-up check uses,
 * from the event's `usedRankingUnit` / `usedRankingAmount` in the season year.
 * `months` / 4 is May (moment counts months from 0), the setting every event in
 * production uses.
 *
 * Current behaviour, no regulation. Only `months` is supported: no event uses
 * `weeks` or `days` (research R7), whose moment semantics depended on today's
 * date. Throws when the setting is missing or uses another unit.
 */
export function lineUpRankingWindow(event: LineUpRankingSetting): CalendarRange {
  const { season, usedRankingUnit, usedRankingAmount } = event;
  if (!usedRankingUnit || !usedRankingAmount) {
    throw new Error("EventCompetition usedRankingUnit is not set");
  }
  if (usedRankingUnit !== "months") {
    throw new Error(
      `EventCompetition usedRankingUnit "${usedRankingUnit}" is not supported, use "months"`
    );
  }
  assertSeason(season);

  // Date.UTC rolls months past December into the next year, as moment did.
  const first = new Date(Date.UTC(season, usedRankingAmount, 1));
  const last = new Date(Date.UTC(season, usedRankingAmount + 1, 0));
  return {
    from: calendarDate(first.getUTCFullYear(), first.getUTCMonth() + 1, 1),
    to: calendarDate(last.getUTCFullYear(), last.getUTCMonth() + 1, last.getUTCDate()),
  };
}
