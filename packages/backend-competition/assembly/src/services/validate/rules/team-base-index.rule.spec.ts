import { AssemblyValidationData } from "../../../models";
import { TeamBaseIndexRule } from "./team-base-index.rule";

/**
 * Except in team 1, the team index of the titulars may not be stronger
 * (lower) than the base index (C320 art. 51§6, second list). Team 1 is
 * checked against the division instead (team-subevent-index).
 *
 * Example: team 2 in 2e provinciale heren with base index 50.
 */
const lineUp = (teamIndex: number, teamNumber = 2) =>
  ({
    teamIndex,
    team: { teamNumber },
    meta: { competition: { teamIndex: 50, players: [] } },
  }) as unknown as AssemblyValidationData;

const validate = (data: AssemblyValidationData) => new TeamBaseIndexRule().validate(data);

describe("TeamBaseIndexRule (C320 art. 51§6)", () => {
  it("reports titulars stronger than the base index", async () => {
    // Titulars with sum index 10, 11, 13 and 14.
    const result = await validate(lineUp(48));
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: "all.competition.team-assembly.errors.team-index",
      params: { teamIndex: 48, baseIndex: 50 },
    });
  });

  it("accepts titulars equal to or weaker than the base index", async () => {
    // Titulars with sum index 12, 12, 13 and 13.
    expect((await validate(lineUp(50))).valid).toBe(true);
    expect((await validate(lineUp(55))).valid).toBe(true);
  });

  it("does not check team 1", async () => {
    expect((await validate(lineUp(40, 1))).valid).toBe(true);
  });
});
