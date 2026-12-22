import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import { LevelType, SubEventTypeEnum } from "../enums";
import {
  competitionHolidayOn,
  competitionHolidays,
  competitionWeeks,
  easterSunday,
  encounterWeekCompetition,
  isoWeek,
  weekCompetition,
  weekCompetitionOfEventType,
} from "./competition-calendar";

/** An instant written as Brussels wall-clock time with its UTC offset. */
const brussels = (localIso: string, offset: "+01:00" | "+02:00") =>
  new Date(`${localIso}${offset}`);

// Runs in Europe/Brussels (the default) and again in UTC: every result must be the same.
describe(`competition calendar (process TZ ${process.env["TZ"]})`, () => {
  describe("isoWeek", () => {
    it.each([
      ["2026-11-14", 2026, 46],
      ["2026-11-21", 2026, 47],
      ["2026-11-28", 2026, 48],
      ["2026-12-05", 2026, 49],
      ["2026-09-12", 2026, 37],
      ["2026-10-31", 2026, 44],
      ["2027-02-06", 2027, 5],
      // 2026 has 53 ISO weeks; 1 January 2027 is in its last week
      ["2026-12-31", 2026, 53],
      ["2027-01-01", 2026, 53],
      ["2027-01-04", 2027, 1],
      // 29 December 2025 is in week 1 of 2026
      ["2025-12-29", 2026, 1],
    ] as const)("%s → week %i of %i", (date, year, week) => {
      expect(isoWeek(date)).toEqual({ year, week });
    });

    it("reads an instant on the Brussels calendar", () => {
      // Sunday 15 November 2026 23:30 Brussels is Sunday 22:30 UTC: still week 46
      expect(isoWeek(brussels("2026-11-15T23:30:00", "+01:00")).week).toBe(46);
      // Monday 16 November 2026 00:30 Brussels is Sunday 23:30 UTC: week 47
      expect(isoWeek(brussels("2026-11-16T00:30:00", "+01:00")).week).toBe(47);
    });
  });

  describe("weekCompetition (C320 art. 26§6)", () => {
    it.each([
      // 2026-27 starts in an even year: mixed in the even weeks
      ["2026-11-14", "mixed"], // week 46
      ["2026-11-21", "men-women"], // week 47
      ["2026-11-28", "mixed"], // week 48
      ["2026-12-05", "men-women"], // week 49
      ["2027-02-06", "men-women"], // week 5
      // Week 53 of 2026 and week 1 of 2027 are both odd: two men's and women's weeks in a row
      ["2026-12-31", "men-women"], // week 53
      ["2027-01-04", "men-women"], // week 1
    ] as const)("season 2026: %s → %s", (date, competition) => {
      expect(weekCompetition(2026, date)).toBe(competition);
    });

    it.each([
      // 2027-28 starts in an odd year: mixed in the odd weeks
      ["2027-11-13", "mixed"], // week 45
      ["2027-11-20", "men-women"], // week 46
    ] as const)("season 2027: %s → %s", (date, competition) => {
      expect(weekCompetition(2027, date)).toBe(competition);
    });

    it("takes an instant", () => {
      expect(weekCompetition(2026, brussels("2026-11-28T19:00:00", "+01:00"))).toBe("mixed");
    });

    it("rejects a season that is not a whole year", () => {
      expect(() => weekCompetition(2026.5, "2026-11-14")).toThrow(RangeError);
    });
  });

  describe("weekCompetitionOfEventType", () => {
    it.each([
      [SubEventTypeEnum.MX, "mixed"],
      [SubEventTypeEnum.M, "men-women"],
      [SubEventTypeEnum.F, "men-women"],
      [SubEventTypeEnum.NATIONAL, null],
      [undefined, null],
    ])("%s → %s", (eventType, competition) => {
      expect(weekCompetitionOfEventType(eventType)).toBe(competition);
    });
  });

  describe("encounterWeekCompetition", () => {
    it.each([
      [LevelType.PROV, SubEventTypeEnum.MX, "mixed"],
      [LevelType.LIGA, SubEventTypeEnum.M, "men-women"],
      [LevelType.PROV, SubEventTypeEnum.F, "men-women"],
    ] as const)("%s %s → %s", (level, type, expected) => {
      expect(encounterWeekCompetition(level, type)).toBe(expected);
    });

    it.each([
      // National events: the sync stores their sub-events as MX
      [LevelType.NATIONAL, SubEventTypeEnum.MX],
      // Events without a level: youth and recreational competitions
      [null, SubEventTypeEnum.M],
      [undefined, SubEventTypeEnum.MX],
      // A Flemish event with a sub-event type that has no week split
      [LevelType.PROV, SubEventTypeEnum.NATIONAL],
      [LevelType.LIGA, null],
    ] as const)("%s %s → no week split", (level, type) => {
      expect(encounterWeekCompetition(level, type)).toBeNull();
    });
  });

  describe("competitionWeeks", () => {
    const weeks = competitionWeeks(2026);

    it("starts with the week of 1 September and ends with the week of 30 April", () => {
      // 1 September 2026 is a Tuesday in week 36; 30 April 2027 a Friday in week 17
      expect(weeks[0]).toEqual({ year: 2026, week: 36, start: "2026-08-31", competition: "mixed" });
      expect(weeks[weeks.length - 1]).toEqual({
        year: 2027,
        week: 17,
        start: "2027-04-26",
        competition: "men-women",
      });
    });

    it("lists every week once, each starting on a Monday seven days after the previous", () => {
      // weeks 36-53 of 2026 and 1-17 of 2027
      expect(weeks).toHaveLength(18 + 17);
      for (let i = 1; i < weeks.length; i++) {
        const previous = new Date(`${weeks[i - 1].start}T12:00:00Z`).getTime();
        const current = new Date(`${weeks[i].start}T12:00:00Z`).getTime();
        expect(current - previous).toBe(7 * 24 * 3600 * 1000);
        expect(new Date(`${weeks[i].start}T12:00:00Z`).getUTCDay()).toBe(1);
      }
    });

    it("gives each week the competition weekCompetition gives its days", () => {
      for (const week of weeks) {
        expect(week.competition).toBe(weekCompetition(2026, week.start));
        expect(isoWeek(week.start)).toEqual({ year: week.year, week: week.week });
      }
      // 2026-27: mixed in the even weeks, so weeks 53 and 1 are both men's and women's
      expect(weeks.find((w) => w.year === 2026 && w.week === 46)?.competition).toBe("mixed");
      expect(weeks.find((w) => w.year === 2026 && w.week === 53)?.competition).toBe("men-women");
      expect(weeks.find((w) => w.year === 2027 && w.week === 1)?.competition).toBe("men-women");
    });

    it("starts on 1 September itself when that is a Monday", () => {
      // 1 September 2025 is a Monday
      expect(competitionWeeks(2025)[0].start).toBe("2025-09-01");
    });

    it("refuses an invalid season", () => {
      expect(() => competitionWeeks(Number.NaN)).toThrow();
    });
  });

  describe("easterSunday", () => {
    it.each([
      [2026, "2026-04-05"],
      [2027, "2027-03-28"],
      [2028, "2028-04-16"],
      [2038, "2038-04-25"], // latest possible date
      [2285, "2285-03-22"], // earliest possible date
    ])("%i → %s", (year, date) => {
      expect(easterSunday(year)).toBe(date);
    });
  });

  describe("competitionHolidays", () => {
    it("lists the holidays of season 2026-27 in date order", () => {
      expect(competitionHolidays(2026)).toEqual([
        { date: "2026-11-11", holiday: "armistice" },
        { date: "2026-12-24", holiday: "christmas-eve" },
        { date: "2026-12-25", holiday: "christmas" },
        { date: "2026-12-31", holiday: "new-years-eve" },
        { date: "2027-01-01", holiday: "new-year" },
        { date: "2027-03-28", holiday: "easter" },
        { date: "2027-03-29", holiday: "easter-monday" },
      ]);
    });
  });

  describe("competitionHolidayOn", () => {
    it.each([
      ["2026-11-11", "armistice"],
      ["2026-12-24", "christmas-eve"],
      ["2026-12-25", "christmas"],
      ["2026-12-31", "new-years-eve"],
      ["2027-01-01", "new-year"],
      ["2027-03-28", "easter"],
      ["2027-03-29", "easter-monday"],
      ["2026-11-12", null],
      ["2026-04-06", "easter-monday"],
      ["2027-04-05", null],
    ] as const)("%s → %s", (date, holiday) => {
      expect(competitionHolidayOn(date)).toBe(holiday);
    });

    it("reads an instant on the Brussels calendar", () => {
      // 11 November 2026 00:30 Brussels is 10 November 23:30 UTC
      expect(competitionHolidayOn(brussels("2026-11-11T00:30:00", "+01:00"))).toBe("armistice");
      // 10 November 2026 23:30 Brussels is 10 November 22:30 UTC
      expect(competitionHolidayOn(brussels("2026-11-10T23:30:00", "+01:00"))).toBeNull();
    });
  });
});

alsoRunInTimezone(__filename, "UTC");
