import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { TeamCompleteRule } from "./team-complete.rule";

/**
 * A team fills in the whole line-up (C320 art. 52§1-§2), but may play with an
 * incomplete team and then loses the lowest matches (art. 56). Badminton
 * Vlaanderen (BAD-454, S4-V7): the club may save it; Badman warns that the
 * line-up is incomplete.
 */
const player = (id: string) => ({ id, fullName: id }) as unknown as Player;
const [a, b, c, d] = ["a", "b", "c", "d"].map(player);

const complete: Partial<AssemblyValidationData> = {
  type: SubEventTypeEnum.M,
  single1: a,
  single2: b,
  single3: c,
  single4: d,
  double1: [a, b],
  double2: [a, c],
  double3: [b, d],
  double4: [c, d],
};

const validate = (data: Partial<AssemblyValidationData>) =>
  new TeamCompleteRule().validate(data as AssemblyValidationData);

describe("TeamCompleteRule (C320 art. 52§1-§2, 56)", () => {
  it("accepts a line-up with every match filled in", async () => {
    const result = await validate(complete);
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("warns, without an error, for a men's team of 3 players with 2 matches empty", async () => {
    const result = await validate({ ...complete, single4: undefined, double4: undefined });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      {
        message: "all.competition.team-assembly.warnings.incomplete",
        params: { missing: 2, games: ["single4", "double4"] },
      },
    ]);
  });

  it("counts a double with one player as empty", async () => {
    const result = await validate({ ...complete, double2: [a] as unknown as [Player, Player] });
    expect(result.warnings?.[0]?.params).toEqual({ missing: 1, games: ["double2"] });
  });

  it("warns for an empty line-up", async () => {
    const result = await validate({ type: SubEventTypeEnum.MX });
    expect(result.valid).toBe(true);
    expect(result.warnings?.[0]?.params).toMatchObject({ missing: 8 });
  });
});
