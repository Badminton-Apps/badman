import { Player } from "@badman/backend-database";
import { DisciplineLevels, SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { PlayerSubstituteLevelRule } from "./player-substitute-level.rule";

/**
 * A substitute never has a smaller line-up index than the player he replaces
 * (C320 art. 53§3). One who is stronger than every titular in every match
 * they play can never come in. Badminton Vlaanderen (BAD-454, S4-V8): Badman
 * may warn. The line-up index is the ranking on the playing date
 * (`orderLevels`, art. 51§2). Lower levels are stronger.
 */
const man = (id: string) => ({ id, fullName: id, gender: "M" }) as unknown as Player;
const woman = (id: string) => ({ id, fullName: id, gender: "F" }) as unknown as Player;

const levels = (single: number, double: number, mix = 12): DisciplineLevels => ({
  single,
  double,
  mix,
});

const [t1, t2, t3, t4] = ["t1", "t2", "t3", "t4"].map(man);

/** A men's team with titulars of single and double 7, 7, 8 and 8. */
const mensTeam = (sub: Player, subLevels: DisciplineLevels) =>
  ({
    type: SubEventTypeEnum.M,
    system: { amountOfLevels: 12 },
    single1: t1,
    single2: t2,
    single3: t3,
    single4: t4,
    double1: [t1, t2],
    double2: [t1, t3],
    double3: [t2, t4],
    double4: [t3, t4],
    subtitudes: [sub],
    orderLevels: new Map([
      ["t1", levels(7, 7)],
      ["t2", levels(7, 7)],
      ["t3", levels(8, 8)],
      ["t4", levels(8, 8)],
      [sub.id, subLevels],
    ]),
  }) as unknown as AssemblyValidationData;

const validate = (data: AssemblyValidationData) => new PlayerSubstituteLevelRule().validate(data);

describe("PlayerSubstituteLevelRule (C320 art. 53§3)", () => {
  it("warns for a substitute stronger than every titular", async () => {
    const result = await validate(mensTeam(man("s"), levels(5, 5)));
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      {
        message: "all.competition.team-assembly.warnings.substitute-too-strong",
        params: { player: { id: "s", fullName: "s" } },
      },
    ]);
  });

  it("accepts a substitute as strong as the weakest titular", async () => {
    const result = await validate(mensTeam(man("s"), levels(8, 8)));
    expect(result.warnings).toEqual([]);
  });

  it("accepts a substitute who can come in for a double, though not for a single", async () => {
    const result = await validate(mensTeam(man("s"), levels(5, 9)));
    expect(result.warnings).toEqual([]);
  });

  it("does not warn without titulars", async () => {
    const result = await validate({
      type: SubEventTypeEnum.M,
      subtitudes: [man("s")],
      orderLevels: new Map([["s", levels(1, 1)]]),
    } as unknown as AssemblyValidationData);
    expect(result.warnings).toEqual([]);
  });

  describe("mixed team", () => {
    const [m1, m2] = [man("m1"), man("m2")];
    const [f1, f2] = [woman("f1"), woman("f2")];
    const mixed = (sub: Player, subLevels: DisciplineLevels) =>
      ({
        type: SubEventTypeEnum.MX,
        system: { amountOfLevels: 12 },
        single1: m1,
        single2: m2,
        single3: f1,
        single4: f2,
        double1: [m1, m2],
        double2: [f1, f2],
        double3: [m1, f1],
        double4: [m2, f2],
        subtitudes: [sub],
        orderLevels: new Map([
          ["m1", levels(6, 6, 6)],
          ["m2", levels(6, 6, 6)],
          ["f1", levels(9, 9, 9)],
          ["f2", levels(9, 9, 9)],
          [sub.id, subLevels],
        ]),
      }) as unknown as AssemblyValidationData;

    it("compares a man only with the men", async () => {
      // Weaker than both women, but stronger than both men in every match.
      const result = await validate(mixed(man("s"), levels(5, 5, 5)));
      expect(result.warnings).toHaveLength(1);
    });

    it("accepts a woman who can replace a woman", async () => {
      const result = await validate(mixed(woman("s"), levels(9, 9, 9)));
      expect(result.warnings).toEqual([]);
    });

    it("lets a man come in for the mixed double alone", async () => {
      const result = await validate(mixed(man("s"), levels(5, 5, 7)));
      expect(result.warnings).toEqual([]);
    });
  });
});
