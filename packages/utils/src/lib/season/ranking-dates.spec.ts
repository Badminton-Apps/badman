import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import { enrollmentRankingDate, lineUpOrderRankingDate } from "./ranking-dates";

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
});

alsoRunInTimezone(__filename, "UTC");
