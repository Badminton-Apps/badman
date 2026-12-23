import {
  assertSeason,
  BRUSSELS_TIME_ZONE,
  CalendarDate,
  CalendarRange,
  calendarDate,
  InstantRange,
  parseCalendarDate,
  resolveCalendarDate,
  Season,
  storedInstant,
} from "./calendar";

/**
 * Season concepts, one named function per concept (spec 039, US1).
 *
 * Functions that take a moment accept an instant (`Date`) or a calendar date
 * (`YYYY-MM-DD`). An instant is read on the Brussels calendar unless another
 * `timeZone` is passed, so a server in UTC gives the same answer as one in
 * Brussels. Functions that return instants for the database document which
 * storage convention they use (research R3).
 */

/** First half: calendar year = season. Second half: calendar year = season + 1. */
export type SeasonHalf = "first" | "second";

/**
 * The season "now" means for enrollment: it switches on 1 May.
 * 30 April 2027 → 2026, 1 May 2027 → 2027. Defaults to the current moment.
 *
 * Practical rule, no regulation: teams enroll in May for the season that
 * starts in September (enrollment deadline C320 art. 21§1). Badminton
 * Vlaanderen (BAD-397): enrollment opens at the earliest on 1 May, after the
 * last encounters of 30 April.
 *
 * Not the season of an encounter, which can still be played in May: use
 * `encounterSeason` for that.
 */
export function enrollmentSeason(
  at: Date | CalendarDate = new Date(),
  timeZone: string = BRUSSELS_TIME_ZONE
): Season {
  const { year, month } = parseCalendarDate(resolveCalendarDate(at, timeZone));
  return month >= 5 ? year : year - 1;
}

/**
 * The season an encounter played at `at` belongs to: it switches on 1 July.
 * 20 May 2027 → 2026, 30 June 2027 → 2026, 1 July 2027 → 2027,
 * 31 August 2026 → 2026. Defaults to the current moment.
 *
 * The competition runs from 1 September to 30 April (C320 art. 1§2), but
 * Badminton Vlaanderen (BAD-397) counts an encounter that exceptionally moves
 * to May for the season that ended in April, and one played on 31 August for
 * the season that starts in September. The switch on 1 July lies between
 * those: it is the day results of the old season can no longer be pushed
 * (`isScoreEntrySeasonOpen`) and the day transfers and loans take effect
 * (C925, C950).
 */
export function encounterSeason(
  at: Date | CalendarDate = new Date(),
  timeZone: string = BRUSSELS_TIME_ZONE
): Season {
  const { year, month } = parseCalendarDate(resolveCalendarDate(at, timeZone));
  return month >= 7 ? year : year - 1;
}

/**
 * The season of an encounter: its event's season, or the season of the
 * encounter date when the event has none (`encounterSeason`, the current
 * moment without a date). The event's season wins because an encounter moved
 * past 30 June still belongs to the event it was drawn in.
 */
export function seasonOfEncounter(
  eventSeason: Season | null | undefined,
  encounterDate: Date | null | undefined,
  timeZone: string = BRUSSELS_TIME_ZONE
): Season {
  return eventSeason ?? encounterSeason(encounterDate ?? new Date(), timeZone);
}

/**
 * The instants whose `encounterSeason` is `season`: 1 July `season` 00:00 up
 * to and including 30 June `season + 1` 23:59:59.999, Brussels time.
 *
 * Badminton Vlaanderen (BAD-397), see `encounterSeason`. The bounds are
 * midnight in Brussels, the same day boundary `encounterSeason` reads (research
 * R3), see `storedInstant`.
 */
export function encounterSeasonWindow(season: Season): InstantRange {
  assertSeason(season);
  const nextStart = storedInstant(calendarDate(season + 1, 7, 1));
  return {
    start: storedInstant(calendarDate(season, 7, 1)),
    end: new Date(nextStart.getTime() - 1),
  };
}

/**
 * The competition season: 1 September `season` up to and including 30 April
 * `season + 1`.
 *
 * C320 art. 1§2.
 */
export function competitionSeasonWindow(season: Season): CalendarRange {
  assertSeason(season);
  return { from: calendarDate(season, 9, 1), to: calendarDate(season + 1, 4, 30) };
}

/**
 * Whether the calendar date of `at` lies in the competition season, both ends
 * included.
 *
 * C320 art. 1§2.
 */
export function isInCompetitionSeason(
  at: Date | CalendarDate,
  season: Season,
  timeZone: string = BRUSSELS_TIME_ZONE
): boolean {
  const date = resolveCalendarDate(at, timeZone);
  const { from, to } = competitionSeasonWindow(season);
  return date >= from && date <= to;
}

/**
 * The half of the season a date falls in: calendar year = season → "first",
 * calendar year = season + 1 → "second", any other year → null.
 *
 * C320 art. 20§3 and 26§5 (first half September–December, second half
 * January–April). Badminton Vlaanderen (BAD-397): 1 January is the first day
 * of the second half, and the date the encounter is actually played decides
 * its half. The split by calendar year also puts exceptional May encounters in
 * the second half and one on 31 August in the first half.
 */
export function seasonHalf(
  at: Date | CalendarDate,
  season: Season,
  timeZone: string = BRUSSELS_TIME_ZONE
): SeasonHalf | null {
  assertSeason(season);
  const { year } = parseCalendarDate(resolveCalendarDate(at, timeZone));
  if (year === season) {
    return "first";
  }
  if (year === season + 1) {
    return "second";
  }
  return null;
}

/**
 * The calendar dates of the season membership: 1 July `season` up to and
 * including 30 June `season + 1`.
 *
 * C925 (transfers) and C950 (loans) take effect on 1 July.
 */
export function membershipPeriod(season: Season): CalendarRange {
  assertSeason(season);
  return { from: calendarDate(season, 7, 1), to: calendarDate(season + 1, 6, 30) };
}

/**
 * The membership window as stored instants: 1 July `season` 00:00 up to and
 * including 30 June `season + 1` 23:59:59.999, Brussels time.
 *
 * C925, C950. Midnight in Brussels is how memberships are stored (research R3),
 * see `storedInstant`.
 */
export function membershipWindow(season: Season): InstantRange {
  const { from } = membershipPeriod(season);
  const nextStart = storedInstant(membershipPeriod(season + 1).from);
  return { start: storedInstant(from), end: new Date(nextStart.getTime() - 1) };
}

/**
 * The moment at which club membership is checked for an enrollment: midday on
 * 1 July `season`, Brussels time, the first day of the membership window.
 *
 * C925, C950: transfers and loans take effect on 1 July. Midday instead of
 * midnight because not every membership is stored at midnight in Brussels
 * (research R3, docs/tech-debt.md): older rows and memberships clubs enter
 * through the frontend sit at midnight UTC. At midday a membership that starts
 * on 1 July counts and one that ends on 30 June does not, stored either way
 * (BAD-400).
 */
export function membershipCheckInstant(season: Season): Date {
  const firstDay = storedInstant(membershipPeriod(season).from);
  // No change of summer time on 1 July, so midday is 12 hours after midnight.
  return new Date(firstDay.getTime() + 12 * 60 * 60 * 1000);
}

/**
 * Whether results of `season` may still be pushed to toernooi.nl at `at`, i.e.
 * whether the season is not closed yet there: it closes on 1 July of
 * `season + 1` (docs/result-entry-rules.md). It does not decide who may enter
 * a result in Badman.
 *
 * There is no lower bound on purpose: who may enter or correct a result, and
 * until when, is decided per encounter (the game leader until 36 hours after
 * the planned start, the sports commission without a deadline; C320 art. 62,
 * docs/result-entry-rules.md), not per season.
 *
 * Practical rule, no regulation: the competition ends on 30 April, but an
 * encounter can exceptionally still be played in May (Badminton Vlaanderen,
 * BAD-397), and its result and corrections still have to be entered after
 * that. Closing on 1 July leaves room for both.
 */
export function isScoreEntrySeasonOpen(
  at: Date | CalendarDate,
  season: Season,
  timeZone: string = BRUSSELS_TIME_ZONE
): boolean {
  assertSeason(season);
  return resolveCalendarDate(at, timeZone) < calendarDate(season + 1, 7, 1);
}

/**
 * The oldest season whose results can still be entered at `at`: switches on
 * 1 July, the same day as `encounterSeason`, so a season stays open for
 * results as long as encounters belong to it.
 *
 * Practical rule, no regulation (see `isScoreEntrySeasonOpen`).
 */
export function oldestOpenScoreEntrySeason(
  at: Date | CalendarDate,
  timeZone: string = BRUSSELS_TIME_ZONE
): Season {
  return encounterSeason(at, timeZone);
}
