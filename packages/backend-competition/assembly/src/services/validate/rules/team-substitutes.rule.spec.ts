import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { TeamSubstitutesRule } from "./team-substitutes.rule";

/**
 * At most 4 substitutes: a men's team 4 men, a women's team 4 women, a mixed
 * team 2 men and 2 women (C320 art. 53§6). Badminton Vlaanderen (BAD-454,
 * S4-V8): Badman checks the number and the gender.
 */
const man = (id: string) => ({ id, fullName: id, gender: "M" }) as unknown as Player;
const woman = (id: string) => ({ id, fullName: id, gender: "F" }) as unknown as Player;

const validate = (data: Partial<AssemblyValidationData>) =>
  new TeamSubstitutesRule().validate(data as AssemblyValidationData);

describe("TeamSubstitutesRule (C320 art. 53§6)", () => {
  it("accepts 4 men as substitutes of a men's team", async () => {
    const result = await validate({
      type: SubEventTypeEnum.M,
      subtitudes: ["a", "b", "c", "d"].map(man),
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("reports a 5th substitute", async () => {
    const result = await validate({
      type: SubEventTypeEnum.M,
      subtitudes: ["a", "b", "c", "d", "e"].map(man),
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        message: "all.competition.team-assembly.errors.substitutes-max",
        params: { max: 4, count: 5 },
      },
    ]);
  });

  it("counts a player listed twice once", async () => {
    const a = man("a");
    const result = await validate({
      type: SubEventTypeEnum.M,
      subtitudes: [a, a, man("b"), man("c"), man("d")],
    });
    expect(result.valid).toBe(true);
  });

  it("reports a woman as substitute of a men's team", async () => {
    const result = await validate({
      type: SubEventTypeEnum.M,
      subtitudes: [man("a"), woman("sarah")],
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        message: "all.competition.team-assembly.errors.player-gender",
        params: { player: { id: "sarah", fullName: "sarah", gender: "F" }, gender: "M" },
      },
    ]);
  });

  it("reports a man as substitute of a women's team", async () => {
    const result = await validate({
      type: SubEventTypeEnum.F,
      subtitudes: [woman("a"), man("jan")],
    });
    expect(result.errors).toEqual([
      {
        message: "all.competition.team-assembly.errors.player-gender",
        params: { player: { id: "jan", fullName: "jan", gender: "M" }, gender: "F" },
      },
    ]);
  });

  it("accepts 2 men and 2 women as substitutes of a mixed team", async () => {
    const result = await validate({
      type: SubEventTypeEnum.MX,
      subtitudes: [man("a"), man("b"), woman("c"), woman("d")],
    });
    expect(result.valid).toBe(true);
  });

  it("reports a 3rd man as substitute of a mixed team", async () => {
    const result = await validate({
      type: SubEventTypeEnum.MX,
      subtitudes: [man("a"), man("b"), man("c"), woman("d")],
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        message: "all.competition.team-assembly.errors.substitutes-gender-max",
        params: { gender: "M", max: 2, count: 3 },
      },
    ]);
  });

  it("reports a 3rd woman as substitute of a mixed team", async () => {
    const result = await validate({
      type: SubEventTypeEnum.MX,
      subtitudes: [woman("a"), woman("b"), woman("c")],
    });
    expect(result.errors).toEqual([
      {
        message: "all.competition.team-assembly.errors.substitutes-gender-max",
        params: { gender: "F", max: 2, count: 3 },
      },
    ]);
  });

  it("accepts a line-up without substitutes", async () => {
    const result = await validate({ type: SubEventTypeEnum.MX });
    expect(result.valid).toBe(true);
  });
});
