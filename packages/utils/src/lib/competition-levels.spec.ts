import { competitionLevels } from "./competition-levels";
import { enrollmentLevels } from "./enrollment-index";
import { getRankingProtected } from "./get-ranking-protected";

/**
 * A player's levels for the competition (C700 art. 707.3 and 712; BAD-408),
 * with the answers of Badminton Vlaanderen (2026-11-27):
 * - S2-V2, S3-V18: a player without a ranking, new or foreign, has 12 in
 *   every discipline. 12 is the weakest level; 14 does not exist.
 * - S3-V17: at most two levels between disciplines, everywhere.
 * - S3-V3: a discipline missing from the publication has no single answer;
 *   Badman uses the lower bound of art. 712, best level plus two.
 */
describe("competitionLevels (BAD-408)", () => {
  it("gives a player without a ranking 12 in every discipline (S2-V2, S3-V18)", () => {
    expect(competitionLevels(null)).toEqual({ single: 12, double: 12, mix: 12 });
    expect(competitionLevels({})).toEqual({ single: 12, double: 12, mix: 12 });
    expect(competitionLevels({ single: null, double: null, mix: null })).toEqual({
      single: 12,
      double: 12,
      mix: 12,
    });
  });

  it("gives a missing discipline the best level plus two (C-16)", () => {
    expect(competitionLevels({ single: 5 })).toEqual({ single: 5, double: 7, mix: 7 });
  });

  it("never goes weaker than 12", () => {
    expect(competitionLevels({ single: 11 })).toEqual({ single: 11, double: 12, mix: 12 });
  });

  it("keeps at most two levels between disciplines (C700 art. 712, C-15, S3-V17)", () => {
    expect(competitionLevels({ single: 4, double: 8, mix: 7 })).toEqual({
      single: 4,
      double: 6,
      mix: 6,
    });
  });

  it("keeps a player within the limits as published", () => {
    expect(competitionLevels({ single: 6, double: 7, mix: 8 })).toEqual({
      single: 6,
      double: 7,
      mix: 8,
    });
  });

  it("uses the ranking system's number of levels and maximum difference", () => {
    expect(competitionLevels({ single: 2 }, { amountOfLevels: 12, maxDiffLevels: 3 })).toEqual({
      single: 2,
      double: 5,
      mix: 5,
    });
    // A system without the values uses 12 and 2 instead of failing.
    expect(competitionLevels({ single: 2 }, { amountOfLevels: undefined })).toEqual({
      single: 2,
      double: 4,
      mix: 4,
    });
  });

  it("treats 0 or a negative level as missing and caps a level beyond 12", () => {
    expect(competitionLevels({ single: 0, double: 2, mix: 1 })).toEqual({
      single: 3,
      double: 2,
      mix: 1,
    });
    expect(competitionLevels({ single: 14, double: 13, mix: 12 })).toEqual({
      single: 12,
      double: 12,
      mix: 12,
    });
  });

  it("does not change the place it gets", () => {
    const place = { single: 4, double: 8, mix: null };
    competitionLevels(place);
    expect(place).toEqual({ single: 4, double: 8, mix: null });
  });

  it("is what getRankingProtected and enrollmentLevels give", () => {
    const place = { single: 4, double: 8, mix: null };
    const expected = { single: 4, double: 6, mix: 6 };
    expect(enrollmentLevels(place)).toEqual(expected);
    expect(getRankingProtected({ ...place }, { amountOfLevels: 12, maxDiffLevels: 2 })).toEqual(
      expected
    );
  });
});
