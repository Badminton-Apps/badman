import { SubEventTypeEnum } from "../enums";
import {
  assertSeason,
  BRUSSELS_TIME_ZONE,
  calendarDate,
  CalendarDate,
  parseCalendarDate,
  resolveCalendarDate,
  Season,
} from "./calendar";

/**
 * The competition calendar: which weeks belong to which competition, and the
 * public holidays Badminton Vlaanderen marks (BAD-465).
 */

/** The competition a week belongs to: the mixed or the men's and women's. */
export type WeekCompetition = "mixed" | "men-women";

/** The public holidays Badminton Vlaanderen marks in the competition calendar. */
export type CompetitionHoliday =
  | "armistice"
  | "christmas-eve"
  | "christmas"
  | "new-years-eve"
  | "new-year"
  | "easter"
  | "easter-monday";

/**
 * The ISO 8601 week of a date: weeks start on Monday, and week 1 is the week
 * with the year's first Thursday. Its year can differ from the calendar year:
 * 1 January 2027 is in week 53 of 2026.
 *
 * An instant is read on the Brussels calendar unless another `timeZone` is
 * passed.
 */
export function isoWeek(
  at: Date | CalendarDate,
  timeZone: string = BRUSSELS_TIME_ZONE
): { year: number; week: number } {
  const { year, month, day } = parseCalendarDate(resolveCalendarDate(at, timeZone));
  const date = new Date(Date.UTC(year, month - 1, day));
  const isoDay = date.getUTCDay() || 7;
  // The Thursday of the same week decides the ISO year
  date.setUTCDate(date.getUTCDate() + 4 - isoDay);
  const isoYear = date.getUTCFullYear();
  const dayOfYear = (date.getTime() - Date.UTC(isoYear, 0, 1)) / 86_400_000;
  return { year: isoYear, week: Math.floor(dayOfYear / 7) + 1 };
}

/**
 * The competition that plays in the week of `at` in `season`. In a season
 * that starts in an even year the mixed competition plays in the even ISO
 * weeks and the men's and women's competition in the odd weeks; in a season
 * that starts in an odd year the other way round. 2026-27: mixed in the even
 * weeks.
 *
 * C320 art. 26§6. Badminton Vlaanderen (S5-V7, BAD-465): a club may still
 * move an encounter to a week of the other competition, Badman only warns.
 */
export function weekCompetition(
  season: Season,
  at: Date | CalendarDate,
  timeZone: string = BRUSSELS_TIME_ZONE
): WeekCompetition {
  assertSeason(season);
  const evenWeek = isoWeek(at, timeZone).week % 2 === 0;
  const mixedInEvenWeeks = season % 2 === 0;
  return evenWeek === mixedInEvenWeeks ? "mixed" : "men-women";
}

/**
 * The week competition a sub-event plays in: mixed for MX, men's and women's
 * for M and F. National sub-events (and an unknown type) follow no week split.
 *
 * C320 art. 26§6.
 */
export function weekCompetitionOfEventType(
  eventType: SubEventTypeEnum | `${SubEventTypeEnum}` | null | undefined
): WeekCompetition | null {
  switch (eventType) {
    case SubEventTypeEnum.MX:
      return "mixed";
    case SubEventTypeEnum.M:
    case SubEventTypeEnum.F:
      return "men-women";
    default:
      return null;
  }
}

/**
 * Easter Sunday of a year in the Gregorian calendar (anonymous Gregorian
 * algorithm, also known as Meeus/Jones/Butcher).
 */
export function easterSunday(year: number): CalendarDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return calendarDate(year, month, day);
}

function addDays(date: CalendarDate, days: number): CalendarDate {
  const { year, month, day } = parseCalendarDate(date);
  const next = new Date(Date.UTC(year, month - 1, day + days));
  return calendarDate(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
}

/** The holidays of a calendar year, in date order. */
function holidaysOfYear(year: number): { date: CalendarDate; holiday: CompetitionHoliday }[] {
  const easter = easterSunday(year);
  return [
    { date: calendarDate(year, 1, 1), holiday: "new-year" as const },
    { date: easter, holiday: "easter" as const },
    { date: addDays(easter, 1), holiday: "easter-monday" as const },
    { date: calendarDate(year, 11, 11), holiday: "armistice" as const },
    { date: calendarDate(year, 12, 24), holiday: "christmas-eve" as const },
    { date: calendarDate(year, 12, 25), holiday: "christmas" as const },
    { date: calendarDate(year, 12, 31), holiday: "new-years-eve" as const },
  ];
}

/**
 * The public holidays in the competition season `season` (1 September
 * `season` to 30 April `season + 1`), in date order: 11 November, 24, 25 and
 * 31 December, 1 January, Easter and Easter Monday.
 *
 * Badminton Vlaanderen (S5-V8, BAD-465): most sports halls are closed on these
 * days, so the calendar marks them. Not a regulation; competition is allowed.
 */
export function competitionHolidays(
  season: Season
): { date: CalendarDate; holiday: CompetitionHoliday }[] {
  assertSeason(season);
  const from = calendarDate(season, 9, 1);
  const to = calendarDate(season + 1, 4, 30);
  return [...holidaysOfYear(season), ...holidaysOfYear(season + 1)].filter(
    ({ date }) => date >= from && date <= to
  );
}

/**
 * The public holiday on the calendar date of `at`, or null. See
 * `competitionHolidays`. An instant is read on the Brussels calendar unless
 * another `timeZone` is passed.
 */
export function competitionHolidayOn(
  at: Date | CalendarDate,
  timeZone: string = BRUSSELS_TIME_ZONE
): CompetitionHoliday | null {
  const date = resolveCalendarDate(at, timeZone);
  const { year } = parseCalendarDate(date);
  return holidaysOfYear(year).find((holiday) => holiday.date === date)?.holiday ?? null;
}
