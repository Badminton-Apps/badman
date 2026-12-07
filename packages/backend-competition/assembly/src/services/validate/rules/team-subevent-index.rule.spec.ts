import { AssemblyValidationData } from "../../../models";
import { TeamSubeventIndexRule } from "./team-subevent-index.rule";

/**
 * The line-up of team 1 against the lower limit of its division (C320 art.
 * 51§6–§7; Badminton Vlaanderen, BAD-402, S2-V15):
 * - 51§6: the team index of the line-up may not be stronger than the lower
 *   limit of the division.
 * - 51§7: when the base index of team 1 is stronger than that lower limit
 *   (for example after relegation), its base index is the limit.
 * This holds whether or not the team was promoted or relegated, so the rule
 * does not look at last season.
 *
 * Example: team 1 in 2e provinciale heren (44-60) with base index 40 may line
 * up with team index 40, not 39.
 */
const TOO_STRONG = "all.competition.team-assembly.errors.team-to-strong";
const TOO_STRONG_BASE = "all.competition.team-assembly.errors.team-to-strong-base";

const lineUp = (
  teamIndex: number,
  options: { baseIndex?: number; teamNumber?: number; minBaseIndex?: number | null } = {}
) =>
  ({
    teamIndex,
    team: { teamNumber: options.teamNumber ?? 1 },
    subEvent: {
      minBaseIndex: options.minBaseIndex === undefined ? 44 : options.minBaseIndex,
      maxBaseIndex: 60,
    },
    meta: { competition: { teamIndex: options.baseIndex, players: [] } },
  }) as unknown as AssemblyValidationData;

const validate = (data: AssemblyValidationData) => new TeamSubeventIndexRule().validate(data);

describe("TeamSubeventIndexRule (line-up, BAD-402)", () => {
  it("allows team 1 up to the lower limit of the division (51§6)", async () => {
    expect((await validate(lineUp(44, { baseIndex: 50 }))).valid).toBe(true);
    const result = await validate(lineUp(43, { baseIndex: 50 }));
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: TOO_STRONG,
      params: { teamIndex: 43, minIndex: 44 },
    });
  });

  it("takes the base index as the limit when it is stronger than the lower limit (51§7)", async () => {
    expect((await validate(lineUp(40, { baseIndex: 40 }))).valid).toBe(true);
    const result = await validate(lineUp(39, { baseIndex: 40 }));
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: TOO_STRONG_BASE,
      params: { teamIndex: 39, baseIndex: 40, divisionMinIndex: 44 },
    });
  });

  it("does not check other teams (the base index rule does)", async () => {
    expect((await validate(lineUp(30, { baseIndex: 40, teamNumber: 2 }))).valid).toBe(true);
  });

  it("uses the lower limit when team 1 has no base index", async () => {
    expect((await validate(lineUp(43))).valid).toBe(false);
    expect((await validate(lineUp(44))).valid).toBe(true);
    // A stored 0 is no index.
    expect((await validate(lineUp(43, { baseIndex: 0 }))).valid).toBe(false);
  });

  it("checks nothing in a division without a lower limit (national or untyped events)", async () => {
    expect((await validate(lineUp(10, { baseIndex: 40, minBaseIndex: null }))).valid).toBe(true);
    expect((await validate(lineUp(10, { baseIndex: 40, minBaseIndex: 0 }))).valid).toBe(true);
  });
});
