import { getISOWeek, getISOWeekYear } from "date-fns";
import { LevelType, SubEventTypeEnum } from "../enums";
import {
  addDays,
  assertSeason,
  BRUSSELS_TIME_ZONE,
  calendarDate,
  CalendarDate,
  parseCalendarDate,
  resolveCalendarDate,
  Season,
} from "./calendar";
import { competitionSeasonWindow } from "./season";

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
  // date-fns reads the date in the process timezone: noon of the calendar
  // date there has the same weekday and week in every timezone.
  const local = new Date(year, month - 1, day, 12);
  return { year: getISOWeekYear(local), week: getISOWeek(local) };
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

/** The event levels of the Flemish competition, which C320 art. 26§6 is about. */
const FLEMISH_LEVELS: readonly (LevelType | `${LevelType}`)[] = [LevelType.PROV, LevelType.LIGA];

/**
 * The week competition an encounter plays in, from its event's level and its
 * sub-event's type: mixed or men's and women's for provincial and league
 * events, null when the week split does not apply.
 *
 * C320 art. 26§6 is about the Flemish competition, so national events (whose
 * sub-events the sync stores as MX) and events without a level, such as youth
 * and recreational competitions, follow no week split (BAD-465).
 */
export function encounterWeekCompetition(
  eventLevel: LevelType | `${LevelType}` | null | undefined,
  eventType: SubEventTypeEnum | `${SubEventTypeEnum}` | null | undefined
): WeekCompetition | null {
  if (!eventLevel || !FLEMISH_LEVELS.includes(eventLevel)) {
    return null;
  }
  return weekCompetitionOfEventType(eventType);
}

/** A week of the competition calendar. */
export interface CompetitionWeek {
  /** ISO week-numbering year */
  year: number;
  /** ISO week */
  week: number;
  /** The Monday the week starts on */
  start: CalendarDate;
  /** The competition that plays in the week */
  competition: WeekCompetition;
}

/** The ISO weekday of a calendar date: 1 for Monday up to 7 for Sunday. */
function isoWeekday(date: CalendarDate): number {
  const { year, month, day } = parseCalendarDate(date);
  return ((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7) + 1;
}

/**
 * The weeks of the competition season `season`, in order: from the week of 1
 * September `season` up to the week of 30 April `season + 1`, each with the
 * competition that plays in it (`weekCompetition`).
 *
 * C320 art. 1§2 and art. 26§6. For the calendar where a club picks a new date
 * (BAD-498).
 */
export function competitionWeeks(season: Season): CompetitionWeek[] {
  const { from, to } = competitionSeasonWindow(season);
  const weeks: CompetitionWeek[] = [];
  for (let start = addDays(from, 1 - isoWeekday(from)); start <= to; start = addDays(start, 7)) {
    weeks.push({ ...isoWeek(start), start, competition: weekCompetition(season, start) });
  }
  return weeks;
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
  const { from, to } = competitionSeasonWindow(season);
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
