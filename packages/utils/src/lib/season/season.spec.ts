import { CalendarDate, storedInstant } from "./calendar";
import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import {
  competitionSeasonWindow,
  encounterSeason,
  encounterSeasonWindow,
  enrollmentSeason,
  isInCompetitionSeason,
  isScoreEntrySeasonOpen,
  membershipCheckInstant,
  membershipPeriod,
  membershipWindow,
  oldestOpenScoreEntrySeason,
  seasonHalf,
  seasonOfEncounter,
} from "./season";

/** An instant written as Brussels wall-clock time with its UTC offset. */
const brussels = (localIso: string, offset: "+01:00" | "+02:00") =>
  new Date(`${localIso}${offset}`);

// Runs in Europe/Brussels (the default) and again in UTC: every result must be the same.
describe(`season module (process TZ ${process.env["TZ"]})`, () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  describe("enrollmentSeason (switches on 1 May)", () => {
    it.each([
      ["30 April 23:59:59.999", brussels("2027-04-30T23:59:59.999", "+02:00"), 2026],
      ["1 May 00:00", brussels("2027-05-01T00:00:00.000", "+02:00"), 2027],
      ["31 December 23:59", brussels("2026-12-31T23:59:00.000", "+01:00"), 2026],
      ["1 January 00:00", brussels("2027-01-01T00:00:00.000", "+01:00"), 2026],
      ["1 September", brussels("2026-09-01T00:00:00.000", "+02:00"), 2026],
      ["29 February (leap year)", brussels("2028-02-29T12:00:00.000", "+01:00"), 2027],
    ])("%s (Brussels time)", (_label, at, expected) => {
      expect(enrollmentSeason(at)).toBe(expected);
    });

    it("uses the Brussels date of an instant, whatever the server timezone", () => {
      // 30 April 22:30 UTC is already 1 May 00:30 in Brussels.
      expect(enrollmentSeason(new Date("2027-04-30T22:30:00.000Z"))).toBe(2027);
    });

    it("uses another timezone when asked", () => {
      expect(enrollmentSeason(new Date("2027-04-30T22:30:00.000Z"), "UTC")).toBe(2026);
    });

    it("accepts a calendar date", () => {
      expect(enrollmentSeason("2027-04-30")).toBe(2026);
      expect(enrollmentSeason("2027-05-01")).toBe(2027);
    });

    it("uses the current moment without input", () => {
      jest.useFakeTimers().setSystemTime(new Date("2027-04-30T21:59:59.999Z"));
      expect(enrollmentSeason()).toBe(2026);

      jest.setSystemTime(new Date("2027-04-30T22:00:00.000Z"));
      expect(enrollmentSeason()).toBe(2027);
    });

    it("throws for an invalid date", () => {
      expect(() => enrollmentSeason(new Date("not a date"))).toThrow(RangeError);
      expect(() => enrollmentSeason("2027-02-30")).toThrow(RangeError);
    });
  });

  describe("encounterSeason (switches on 1 July)", () => {
    it.each([
      // Badminton Vlaanderen (BAD-397): an encounter that exceptionally moves
      // to May still counts for the season that ended in April.
      ["20 May (exceptional late encounter)", brussels("2027-05-20T20:00:00.000", "+02:00"), 2026],
      ["30 June 23:59:59.999", brussels("2027-06-30T23:59:59.999", "+02:00"), 2026],
      ["1 July 00:00", brussels("2027-07-01T00:00:00.000", "+02:00"), 2027],
      // Badminton Vlaanderen (BAD-397): an encounter played on 31 August
      // counted for the season starting in September.
      [
        "31 August (exceptional early encounter)",
        brussels("2026-08-31T20:00:00.000", "+02:00"),
        2026,
      ],
      ["1 September", brussels("2026-09-01T00:00:00.000", "+02:00"), 2026],
      ["31 December 23:59", brussels("2026-12-31T23:59:00.000", "+01:00"), 2026],
      ["1 January 00:00", brussels("2027-01-01T00:00:00.000", "+01:00"), 2026],
      ["30 April", brussels("2027-04-30T20:00:00.000", "+02:00"), 2026],
    ])("%s (Brussels time)", (_label, at, expected) => {
      expect(encounterSeason(at)).toBe(expected);
    });

    it("differs from the enrollment season in May and June only", () => {
      expect(encounterSeason("2027-04-30")).toBe(enrollmentSeason("2027-04-30"));
      expect(encounterSeason("2027-05-01")).toBe(2026);
      expect(enrollmentSeason("2027-05-01")).toBe(2027);
      expect(encounterSeason("2027-06-30")).toBe(2026);
      expect(encounterSeason("2027-07-01")).toBe(enrollmentSeason("2027-07-01"));
    });

    it("uses the Brussels date of an instant, whatever the server timezone", () => {
      // 30 June 22:30 UTC is already 1 July 00:30 in Brussels.
      expect(encounterSeason(new Date("2027-06-30T22:30:00.000Z"))).toBe(2027);
    });

    it("uses another timezone when asked", () => {
      expect(encounterSeason(new Date("2027-06-30T22:30:00.000Z"), "UTC")).toBe(2026);
    });

    it("accepts a calendar date", () => {
      expect(encounterSeason("2027-06-30")).toBe(2026);
      expect(encounterSeason("2027-07-01")).toBe(2027);
    });

    it("uses the current moment without input", () => {
      jest.useFakeTimers().setSystemTime(new Date("2027-06-30T21:59:59.999Z"));
      expect(encounterSeason()).toBe(2026);

      jest.setSystemTime(new Date("2027-06-30T22:00:00.000Z"));
      expect(encounterSeason()).toBe(2027);
    });

    it("throws for an invalid date", () => {
      expect(() => encounterSeason(new Date("not a date"))).toThrow(RangeError);
      expect(() => encounterSeason("2027-02-30")).toThrow(RangeError);
    });
  });

  describe("seasonOfEncounter (the event's season, else the encounter date's)", () => {
    it("uses the event's season when there is one", () => {
      expect(seasonOfEncounter(2025, new Date("2027-01-10T19:00:00.000Z"))).toBe(2025);
    });

    it("falls back to the season of the encounter date, read in Brussels", () => {
      // 30 June 22:30 UTC is already 1 July 00:30 in Brussels.
      expect(seasonOfEncounter(undefined, new Date("2027-06-30T22:30:00.000Z"))).toBe(2027);
      expect(seasonOfEncounter(null, new Date("2027-06-30T21:30:00.000Z"))).toBe(2026);
    });

    it("falls back to the current moment without a date", () => {
      jest.useFakeTimers().setSystemTime(new Date("2027-06-30T22:00:00.000Z"));
      expect(seasonOfEncounter(null, null)).toBe(2027);
      expect(seasonOfEncounter(undefined, undefined)).toBe(2027);
    });
  });

  describe("encounterSeasonWindow (1 July – 30 June, midnight in Brussels)", () => {
    it("returns the stored window, end included", () => {
      const { start, end } = encounterSeasonWindow(2026);
      expect(start.toISOString()).toBe("2026-06-30T22:00:00.000Z");
      expect(end.toISOString()).toBe("2027-06-30T21:59:59.999Z");
    });

    it("holds exactly the instants whose encounterSeason is the season", () => {
      for (const iso of [
        "2026-06-30T21:59:59.999Z",
        "2026-06-30T22:00:00.000Z",
        "2027-05-20T18:00:00.000Z",
        "2027-06-30T21:59:59.999Z",
        "2027-06-30T22:00:00.000Z",
      ]) {
        const at = new Date(iso);
        const { start, end } = encounterSeasonWindow(2026);
        expect(at >= start && at <= end).toBe(encounterSeason(at) === 2026);
      }
    });

    it.each([2026.5, Number.NaN])("throws for season %p", (season) => {
      expect(() => encounterSeasonWindow(season)).toThrow(RangeError);
    });
  });

  describe("competitionSeasonWindow (1 September – 30 April)", () => {
    it("returns the window of the season", () => {
      expect(competitionSeasonWindow(2026)).toEqual({ from: "2026-09-01", to: "2027-04-30" });
    });

    it.each([2026.5, Number.NaN])("throws for season %p", (season) => {
      expect(() => competitionSeasonWindow(season)).toThrow(RangeError);
    });
  });

  describe("isInCompetitionSeason (both ends included)", () => {
    it.each([
      ["31 August 23:59", brussels("2026-08-31T23:59:59.999", "+02:00"), false],
      ["1 September 00:00", brussels("2026-09-01T00:00:00.000", "+02:00"), true],
      ["31 December", brussels("2026-12-31T23:59:00.000", "+01:00"), true],
      ["1 January", brussels("2027-01-01T00:00:00.000", "+01:00"), true],
      ["30 April 23:59", brussels("2027-04-30T23:59:59.999", "+02:00"), true],
      ["1 May 00:00", brussels("2027-05-01T00:00:00.000", "+02:00"), false],
    ])("%s (Brussels time)", (_label, at, expected) => {
      expect(isInCompetitionSeason(at, 2026)).toBe(expected);
    });

    it("uses the Brussels date of an instant", () => {
      // 31 August 22:30 UTC is 1 September 00:30 in Brussels.
      expect(isInCompetitionSeason(new Date("2026-08-31T22:30:00.000Z"), 2026)).toBe(true);
      // 30 April 22:30 UTC is 1 May 00:30 in Brussels.
      expect(isInCompetitionSeason(new Date("2027-04-30T22:30:00.000Z"), 2026)).toBe(false);
    });

    it("accepts a calendar date", () => {
      expect(isInCompetitionSeason("2027-04-30", 2026)).toBe(true);
      expect(isInCompetitionSeason("2027-05-01", 2026)).toBe(false);
    });
  });

  describe("seasonHalf (calendar year = season → first, season + 1 → second)", () => {
    // Badminton Vlaanderen (BAD-397): 1 January is the first day of the second
    // half, and the date the encounter is actually played decides its half.
    it.each([
      ["31 December 23:59", brussels("2026-12-31T23:59:59.999", "+01:00"), "first"],
      ["1 January 00:00", brussels("2027-01-01T00:00:00.000", "+01:00"), "second"],
      [
        "31 August of the season year (early encounter)",
        brussels("2026-08-31T20:00:00.000", "+02:00"),
        "first",
      ],
      [
        "15 May of the next year (late encounters)",
        brussels("2027-05-15T20:00:00.000", "+02:00"),
        "second",
      ],
      ["15 August of the season year", brussels("2026-08-15T20:00:00.000", "+02:00"), "first"],
      ["1 September of the next year", brussels("2027-09-01T20:00:00.000", "+02:00"), "second"],
      ["1 January two years later", brussels("2028-01-01T00:00:00.000", "+01:00"), null],
      ["31 December of the year before", brussels("2025-12-31T20:00:00.000", "+01:00"), null],
    ])("%s (Brussels time)", (_label, at, expected) => {
      expect(seasonHalf(at, 2026)).toBe(expected);
    });

    it("uses the Brussels date of an instant", () => {
      // 31 December 23:30 UTC is 1 January 00:30 in Brussels.
      expect(seasonHalf(new Date("2026-12-31T23:30:00.000Z"), 2026)).toBe("second");
    });

    it("accepts a calendar date", () => {
      expect(seasonHalf("2026-12-31", 2026)).toBe("first");
      expect(seasonHalf("2027-01-01", 2026)).toBe("second");
    });
  });

  describe("membership (1 July – 30 June, stored as midnight in Brussels)", () => {
    it("names the calendar dates of the period", () => {
      expect(membershipPeriod(2026)).toEqual({ from: "2026-07-01", to: "2027-06-30" });
    });

    it("returns the stored window, end included", () => {
      const { start, end } = membershipWindow(2026);
      expect(start.toISOString()).toBe("2026-06-30T22:00:00.000Z");
      expect(end.toISOString()).toBe("2027-06-30T21:59:59.999Z");
    });

    it("checks membership at midday on 1 July, Brussels time", () => {
      expect(membershipCheckInstant(2026).toISOString()).toBe("2026-07-01T10:00:00.000Z");
    });

    it("counts a membership that starts on 1 July and not one that ends on 30 June, stored either way", () => {
      const at = membershipCheckInstant(2026);
      // Midnight in Brussels (the convention) and midnight UTC (older rows).
      expect(new Date("2026-06-30T22:00:00.000Z") <= at).toBe(true);
      expect(new Date("2026-07-01T00:00:00.000Z") <= at).toBe(true);
      expect(new Date("2026-06-30T21:59:59.999Z") < at).toBe(true);
      expect(new Date("2026-06-30T23:59:59.999Z") < at).toBe(true);
    });

    it("places 30 June in the previous season and 1 July in the new one", () => {
      const inWindow = (date: CalendarDate, season: number) => {
        const at = storedInstant(date);
        const { start, end } = membershipWindow(season);
        return at >= start && at <= end;
      };

      expect(inWindow("2027-06-30", 2026)).toBe(true);
      expect(inWindow("2027-06-30", 2027)).toBe(false);
      expect(inWindow("2027-07-01", 2026)).toBe(false);
      expect(inWindow("2027-07-01", 2027)).toBe(true);
    });
  });

  describe("score entry (season open until 1 July of the next year)", () => {
    it.each([
      ["30 June 23:59", brussels("2027-06-30T23:59:59.999", "+02:00"), true],
      ["1 July 00:00", brussels("2027-07-01T00:00:00.000", "+02:00"), false],
      ["during the competition", brussels("2027-02-10T12:00:00.000", "+01:00"), true],
    ])("isScoreEntrySeasonOpen(…, 2026) on %s (Brussels time)", (_label, at, expected) => {
      expect(isScoreEntrySeasonOpen(at, 2026)).toBe(expected);
    });

    it("has no lower bound: it only says the season is not closed yet", () => {
      // Who may enter a result, and until when, is decided per encounter
      // (C320 art. 62, docs/result-entry-rules.md), not per season.
      expect(isScoreEntrySeasonOpen("2020-01-01", 2026)).toBe(true);
    });

    it.each([
      ["30 June 23:59", brussels("2027-06-30T23:59:59.999", "+02:00"), 2026],
      ["1 July 00:00", brussels("2027-07-01T00:00:00.000", "+02:00"), 2027],
      ["31 December", brussels("2026-12-31T23:59:00.000", "+01:00"), 2026],
      ["1 January", brussels("2027-01-01T00:00:00.000", "+01:00"), 2026],
    ])("oldestOpenScoreEntrySeason on %s (Brussels time)", (_label, at, expected) => {
      expect(oldestOpenScoreEntrySeason(at)).toBe(expected);
    });

    it("agree with each other on both sides of 1 July", () => {
      for (const at of [
        brussels("2027-06-30T23:59:59.999", "+02:00"),
        brussels("2027-07-01T00:00:00.000", "+02:00"),
      ]) {
        const oldest = oldestOpenScoreEntrySeason(at);
        expect(isScoreEntrySeasonOpen(at, oldest)).toBe(true);
        expect(isScoreEntrySeasonOpen(at, oldest - 1)).toBe(false);
      }
    });

    it("keeps a season open for results as long as its encounters belong to it", () => {
      for (const at of [
        brussels("2027-05-20T20:00:00.000", "+02:00"),
        brussels("2027-06-30T23:59:59.999", "+02:00"),
        brussels("2027-07-01T00:00:00.000", "+02:00"),
      ]) {
        expect(oldestOpenScoreEntrySeason(at)).toBe(encounterSeason(at));
        expect(isScoreEntrySeasonOpen(at, encounterSeason(at))).toBe(true);
      }
    });
  });
});

alsoRunInTimezone(__filename, "UTC");
