import { Player } from "@badman/backend-database";
import { DisciplineLevels, SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { PlayerOrderRule } from "./player-order.rule";

/**
 * The order of the players follows their ranking on the playing date of the
 * encounter (C320 art. 51§2, 55§1; Badminton Vlaanderen, BAD-407, A4), also
 * when the line-up is checked after a player went up.
 */
const player = (id: string, lastSingle: number) =>
  ({ id, fullName: id, rankingLastPlaces: [{ single: lastSingle }] }) as unknown as Player;

const singles = (orderLevels: Map<string, DisciplineLevels>) =>
  ({
    type: SubEventTypeEnum.M,
    system: { amountOfLevels: 12 },
    single1: player("a", 9),
    single2: player("b", 5),
    orderLevels,
  }) as unknown as AssemblyValidationData;

const levels = (single: number): DisciplineLevels => ({ single, double: 12, mix: 12 });

describe("PlayerOrderRule (BAD-407)", () => {
  it("uses the levels on the playing date, not the current ones", async () => {
    // On the playing date a (6) was stronger than b (7); since then b went up.
    const result = await new PlayerOrderRule().validate(
      singles(
        new Map([
          ["a", levels(6)],
          ["b", levels(7)],
        ])
      )
    );
    expect(result.valid).toBe(true);
  });

  it("reports an order that was wrong on the playing date", async () => {
    const result = await new PlayerOrderRule().validate(
      singles(
        new Map([
          ["a", levels(8)],
          ["b", levels(7)],
        ])
      )
    );
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]?.params).toMatchObject({
      player1: { id: "a", ranking: 8 },
      player2: { id: "b", ranking: 7 },
    });
  });

  it("gives a player without levels the lowest level", async () => {
    const result = await new PlayerOrderRule().validate(singles(new Map([["b", levels(11)]])));
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]?.params).toMatchObject({ player1: { id: "a", ranking: 12 } });
  });
});

/**
 * The order itself (C320 art. 52§7–§9): singles by ascending single level,
 * doubles by ascending sum of both players' (mixed) double level. With an
 * equal sum the pair with the best player plays first; with identical levels
 * the order is free. Lower is stronger.
 */
describe("PlayerOrderRule (C320 art. 52§7-§9)", () => {
  type Levels = Partial<DisciplineLevels>;
  const lineUp = (
    type: SubEventTypeEnum,
    games: Partial<Record<keyof AssemblyValidationData, unknown>>,
    levelsById: Record<string, Levels>
  ) =>
    ({
      type,
      system: { amountOfLevels: 12 },
      ...games,
      orderLevels: new Map(
        Object.entries(levelsById).map(([id, l]) => [id, { single: 12, double: 12, mix: 12, ...l }])
      ),
    }) as unknown as AssemblyValidationData;
  const p = (id: string) => ({ id, fullName: id }) as unknown as Player;
  const [a, b, c, d] = ["a", "b", "c", "d"].map(p);
  const validate = (data: AssemblyValidationData) => new PlayerOrderRule().validate(data);
  const messages = async (data: AssemblyValidationData) =>
    (await validate(data)).errors?.map((e) => e.message);

  it("lets two singles with the same level play in either order", async () => {
    const data = lineUp(
      SubEventTypeEnum.M,
      { single1: a, single2: b },
      { a: { single: 6 }, b: { single: 6 } }
    );
    expect((await validate(data)).valid).toBe(true);
  });

  it.each([
    ["single2", "single3"],
    ["single3", "single4"],
  ])("also checks %s against %s in a men's encounter", async (first, next) => {
    const data = lineUp(
      SubEventTypeEnum.M,
      { [first]: a, [next]: b },
      { a: { single: 6 }, b: { single: 5 } }
    );
    expect(await messages(data)).toEqual([
      "all.competition.team-assembly.errors.player-order-single",
    ]);
  });

  describe("doubles", () => {
    const doubles = (first: [number, number], second: [number, number]) =>
      lineUp(
        SubEventTypeEnum.M,
        { double1: [a, b], double2: [c, d] },
        {
          a: { double: first[0] },
          b: { double: first[1] },
          c: { double: second[0] },
          d: { double: second[1] },
        }
      );

    it("reports a stronger pair after a weaker one", async () => {
      // 6 + 8 = 14 before 7 + 6 = 13.
      expect(await messages(doubles([6, 8], [7, 6]))).toEqual([
        "all.competition.team-assembly.errors.player-order-doubles",
      ]);
    });

    it("puts the pair with the best player first when the sums are equal", async () => {
      // 6 + 8 and 7 + 7: the pair with the 6 plays first.
      expect((await validate(doubles([6, 8], [7, 7]))).valid).toBe(true);
      expect(await messages(doubles([7, 7], [6, 8]))).toEqual([
        "all.competition.team-assembly.errors.player-order-highest",
      ]);
    });

    it("leaves the order free when both pairs have the same levels", async () => {
      expect((await validate(doubles([7, 7], [7, 7]))).valid).toBe(true);
      expect((await validate(doubles([6, 8], [8, 6]))).valid).toBe(true);
    });
  });

  describe("mixed encounters", () => {
    it("orders the mixed doubles by their mixed level", async () => {
      // 5 + 7 = 12 before 6 + 5 = 11.
      const data = lineUp(
        SubEventTypeEnum.MX,
        { double3: [a, b], double4: [c, d] },
        { a: { mix: 5 }, b: { mix: 7 }, c: { mix: 6 }, d: { mix: 5 } }
      );
      const result = await validate(data);
      expect(result.errors).toEqual([
        expect.objectContaining({
          message: "all.competition.team-assembly.errors.player-order-doubles",
          params: expect.objectContaining({ game1: "mix3", game2: "mix4" }),
        }),
      ]);
    });

    it("never compares the men's double with the women's double", async () => {
      const data = lineUp(
        SubEventTypeEnum.MX,
        { double1: [a, b], double2: [c, d] },
        { a: { double: 10 }, b: { double: 10 }, c: { double: 2 }, d: { double: 2 } }
      );
      expect((await validate(data)).valid).toBe(true);
    });

    it.each([
      ["single1", "single2"],
      ["single3", "single4"],
    ])("checks %s against %s", async (first, next) => {
      const data = lineUp(
        SubEventTypeEnum.MX,
        { [first]: a, [next]: b },
        { a: { single: 6 }, b: { single: 5 } }
      );
      expect(await messages(data)).toEqual([
        "all.competition.team-assembly.errors.player-order-single",
      ]);
    });

    it("never compares the men's singles with the women's singles", async () => {
      const data = lineUp(
        SubEventTypeEnum.MX,
        { single2: a, single3: b },
        { a: { single: 6 }, b: { single: 2 } }
      );
      expect((await validate(data)).valid).toBe(true);
    });
  });
});
