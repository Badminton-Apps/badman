import { SubEventTypeEnum } from "@badman/utils";
import { averageLevels, PlayerGames, PlayerLevels } from "./average-level";

/**
 * The average level of a sub-event (BAD-414, S2 research C4): per gender, the
 * players' current levels weighted by the number of games they played in it.
 * These cases pin the behaviour of the old per-row implementation.
 */
describe("averageLevels", () => {
  const games = (playerId: string, gender: "M" | "F", count: number): PlayerGames => ({
    playerId,
    gender,
    games: count,
  });
  const levels = (
    playerId: string,
    single: number | null,
    double: number | null,
    mix: number | null
  ): PlayerLevels => ({ playerId, single, double, mix });

  it("weights each player's level by the games they played", () => {
    const [men] = averageLevels(
      [games("a", "M", 3), games("b", "M", 1)],
      [levels("a", 5, 6, 7), levels("b", 7, 8, 9)],
      SubEventTypeEnum.M
    );

    expect(men).toEqual({
      gender: "M",
      single: (5 * 3 + 7 * 1) / 4,
      singleCount: 4,
      double: (6 * 3 + 8 * 1) / 4,
      doubleCount: 4,
      mix: (7 * 3 + 9 * 1) / 4,
      mixCount: 4,
    });
  });

  it("leaves out a level of 0 or none, per discipline", () => {
    const [men] = averageLevels(
      [games("a", "M", 2), games("b", "M", 1)],
      [levels("a", 0, null, 6), levels("b", 8, 9, 10)],
      SubEventTypeEnum.M
    );

    expect(men).toMatchObject({
      single: 8,
      singleCount: 1,
      double: 9,
      doubleCount: 1,
      mix: (6 * 2 + 10) / 3,
      mixCount: 3,
    });
  });

  it("leaves out players without a ranking place", () => {
    const [men] = averageLevels(
      [games("a", "M", 2), games("unranked", "M", 5)],
      [levels("a", 4, 4, 4)],
      SubEventTypeEnum.M
    );

    expect(men).toMatchObject({ single: 4, singleCount: 2 });
  });

  it("gives zeros when nobody counts", () => {
    expect(averageLevels([], [], SubEventTypeEnum.F)).toEqual([
      { gender: "F", single: 0, singleCount: 0, double: 0, doubleCount: 0, mix: 0, mixCount: 0 },
    ]);
  });

  it("splits by gender: men first, then women, for a mixed sub-event", () => {
    const result = averageLevels(
      [games("m", "M", 1), games("f", "F", 1)],
      [levels("m", 3, 3, 3), levels("f", 9, 9, 9)],
      SubEventTypeEnum.MX
    );

    expect(result.map((r) => [r.gender, r.single])).toEqual([
      ["M", 3],
      ["F", 9],
    ]);
  });

  it("only gives the men's average for a men's sub-event and the women's for a women's", () => {
    const players = [games("m", "M", 1), games("f", "F", 1)];
    const places = [levels("m", 3, 3, 3), levels("f", 9, 9, 9)];

    expect(averageLevels(players, places, SubEventTypeEnum.M).map((r) => r.gender)).toEqual(["M"]);
    expect(averageLevels(players, places, SubEventTypeEnum.F).map((r) => r.gender)).toEqual(["F"]);
  });
});
