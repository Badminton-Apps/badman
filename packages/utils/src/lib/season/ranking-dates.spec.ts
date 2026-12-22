import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import {
  enrollmentRankingDate,
  lineUpOrderRankingDate,
  savedLineUpOrderRankingDate,
} from "./ranking-dates";

// Runs in Europe/Brussels (the default) and again in UTC: every result must be the same.
describe(`ranking reference dates (process TZ ${process.env["TZ"]})`, () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  describe("enrollmentRankingDate (the May evaluation, up to 7 May)", () => {
    // C320 art. 51§1: the May ranking. Badminton Vlaanderen (BAD-401, S2-V1):
    // the evaluation of the first Monday of May; 7 May covers every such date.
    it("returns 7 May of the season", () => {
      expect(enrollmentRankingDate(2026)).toBe("2026-05-07");
      expect(enrollmentRankingDate(2024)).toBe("2024-05-07");
    });

    it("throws for an invalid season", () => {
      expect(() => enrollmentRankingDate(2026.5)).toThrow(RangeError);
    });
  });

  describe("lineUpOrderRankingDate (the playing date of the encounter, BAD-407)", () => {
    it("returns the Brussels calendar date of the encounter", () => {
      // 20:00 Brussels on 14 November, 19:00 UTC.
      expect(lineUpOrderRankingDate(new Date("2026-11-14T19:00:00.000Z"))).toBe("2026-11-14");
      // 00:30 Brussels on 15 November is still 14 November in UTC.
      expect(lineUpOrderRankingDate(new Date("2026-11-14T23:30:00.000Z"))).toBe("2026-11-15");
      expect(lineUpOrderRankingDate("2027-03-06T14:00:00.000Z")).toBe("2027-03-06");
    });

    it("keeps the playing date when the line-up is checked later", () => {
      const played = new Date("2026-11-14T19:00:00.000Z");
      expect(lineUpOrderRankingDate(played, new Date("2027-01-10T10:00:00.000Z"))).toBe(
        "2026-11-14"
      );
    });

    it("uses today without an encounter", () => {
      expect(lineUpOrderRankingDate(undefined, new Date("2026-12-07T23:30:00.000Z"))).toBe(
        "2026-12-08"
      );
      expect(lineUpOrderRankingDate(null, new Date("2026-12-07T10:00:00.000Z"))).toBe("2026-12-07");
    });
  });
  describe("savedLineUpOrderRankingDate (the date a saved line-up was checked against, BAD-456)", () => {
    // 14 November 2026 at 20:00 Brussels.
    const nov14 = new Date("2026-11-14T19:00:00.000Z");
    // 12 December 2026 at 20:00 Brussels.
    const dec12 = new Date("2026-12-12T19:00:00.000Z");

    it("keeps the original date for an encounter finished on a later date (C320 art. 72§3)", () => {
      // Saved before the start of 14 November, finished on 12 December, checked on 13 December.
      expect(
        savedLineUpOrderRankingDate(dec12, "2026-11-14", new Date("2026-12-13T10:00:00.000Z"))
      ).toBe("2026-11-14");
    });

    it("follows the encounter's date before the start, so a move in advance uses the new date", () => {
      // Moved from 14 November to 12 December before 14 November; checked on 1 December.
      expect(
        savedLineUpOrderRankingDate(dec12, "2026-11-14", new Date("2026-12-01T10:00:00.000Z"))
      ).toBe("2026-12-12");
    });

    it("uses the new date of an encounter moved earlier whose line-up was not saved again", () => {
      // Saved on 1 December for Saturday 12 December, moved to Friday 4 December, checked on 5 December.
      const dec4 = new Date("2026-12-04T19:00:00.000Z");
      expect(
        savedLineUpOrderRankingDate(dec4, "2026-12-12", new Date("2026-12-05T10:00:00.000Z"))
      ).toBe("2026-12-04");
    });

    it("counts the start itself as started", () => {
      expect(savedLineUpOrderRankingDate(dec12, "2026-11-14", dec12)).toBe("2026-11-14");
    });

    it("uses the playing date when the line-up has no stored date", () => {
      const later = new Date("2027-01-10T10:00:00.000Z");
      expect(savedLineUpOrderRankingDate(nov14, null, later)).toBe("2026-11-14");
      expect(savedLineUpOrderRankingDate(nov14, undefined, later)).toBe("2026-11-14");
    });

    it("uses today without an encounter date", () => {
      expect(
        savedLineUpOrderRankingDate(null, "2026-11-14", new Date("2026-12-07T23:30:00.000Z"))
      ).toBe("2026-12-08");
    });

    it("throws for a stored date that is not a calendar date", () => {
      expect(() =>
        savedLineUpOrderRankingDate(nov14, "14-11-2026", new Date("2026-12-01T10:00:00.000Z"))
      ).toThrow(RangeError);
    });
  });
});

alsoRunInTimezone(__filename, "UTC");
