import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { PlayerGenderRule } from "./player-gender.rule";

/**
 * Who plays which match (C320 art. 50§2, 52§2, 29§2): a men's team only
 * fields men, a women's team only women. In a mixed encounter men play the
 * men's singles and the men's double, women the women's singles and the
 * women's double, and every mixed double has a man and a woman.
 */
const man = (id: string) => ({ id, fullName: id, gender: "M" }) as unknown as Player;
const woman = (id: string) => ({ id, fullName: id, gender: "F" }) as unknown as Player;

const [m1, m2] = [man("m1"), man("m2")];
const [f1, f2] = [woman("f1"), woman("f2")];

const validate = (data: Partial<AssemblyValidationData>) =>
  new PlayerGenderRule().validate(data as AssemblyValidationData);

describe("PlayerGenderRule (C320 art. 50§2, 52§2)", () => {
  it("accepts a mixed line-up with every player in the right match", async () => {
    const result = await validate({
      type: SubEventTypeEnum.MX,
      single1: m1,
      single2: m2,
      single3: f1,
      single4: f2,
      double1: [m1, m2],
      double2: [f1, f2],
      double3: [m1, f1],
      double4: [m2, f2],
    });
    expect(result.valid).toBe(true);
  });

  it("reports a woman in the men's single of a mixed encounter", async () => {
    const result = await validate({ type: SubEventTypeEnum.MX, single1: f1 });
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: "all.competition.team-assembly.errors.player-gender",
      params: { player: { id: "f1", gender: "F" }, gender: "M" },
    });
  });

  it("reports a mixed double with two men", async () => {
    const result = await validate({ type: SubEventTypeEnum.MX, double3: [m1, m2] });
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: "all.competition.team-assembly.errors.player-genders",
      params: { game: "double3", player1: { id: "m1" }, player2: { id: "m2" } },
    });
  });

  it("reports a mixed double with two women", async () => {
    const result = await validate({ type: SubEventTypeEnum.MX, double4: [f1, f2] });
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: "all.competition.team-assembly.errors.player-genders",
      params: { game: "double4", player1: { id: "f1" }, player2: { id: "f2" } },
    });
  });

  it("reports a woman in a men's team", async () => {
    const result = await validate({ type: SubEventTypeEnum.M, double2: [m1, f1] });
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      params: { player: { id: "f1" }, gender: "M" },
    });
  });

  it("reports a man in a women's team", async () => {
    const result = await validate({ type: SubEventTypeEnum.F, single4: m1 });
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      params: { player: { id: "m1" }, gender: "F" },
    });
  });
});
