import { RankingSystems } from "./enums/rankingsSystemsType.enum";
import { isFederationRankingSystem } from "./ranking-source";

describe("isFederationRankingSystem (BAD-405)", () => {
  it("is true for a system copied from the federation's publications", () => {
    expect(isFederationRankingSystem({ rankingSystem: RankingSystems.VISUAL })).toBe(true);
  });

  it("is false for a system Badman calculates itself", () => {
    expect(isFederationRankingSystem({ rankingSystem: RankingSystems.BVL })).toBe(false);
    expect(isFederationRankingSystem({ rankingSystem: RankingSystems.LFBB })).toBe(false);
    expect(isFederationRankingSystem({})).toBe(false);
    expect(isFederationRankingSystem(null)).toBe(false);
  });
});
