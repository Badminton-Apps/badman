import { Player } from "@badman/backend-database";
import { AssemblyValidationData } from "../../../models";
import { bindsBasePlayers, TeamClubBaseRule } from "./team-club-base.rule";

/**
 * A base player of a team in the same or a higher division may only be lined
 * up in their own team (C320 art. 51§6, second paragraph).
 *
 * Example: 1H plays in 1e provinciale, 2H in 2e provinciale, 3H in 3e
 * provinciale (or, in the last case, also in 2e provinciale).
 */
describe("bindsBasePlayers (C320 art. 51§6)", () => {
  const second = { teamNumber: 2, subEventId: "2e-prov" };

  it("counts the base players of a higher team", () => {
    expect(bindsBasePlayers(second, { teamNumber: 1, subEventId: "1e-prov" })).toBe(true);
  });

  it("does not count the base players of a lower team in a lower division", () => {
    expect(bindsBasePlayers(second, { teamNumber: 3, subEventId: "3e-prov" })).toBe(false);
  });

  it("counts the base players of a lower team in the same division", () => {
    expect(bindsBasePlayers(second, { teamNumber: 3, subEventId: "2e-prov" })).toBe(true);
  });

  it("counts a team with the same number, also in another division", () => {
    expect(bindsBasePlayers(second, { teamNumber: 2, subEventId: "3e-prov" })).toBe(true);
  });

  it("counts a team without a number as team 0", () => {
    expect(bindsBasePlayers(second, { teamNumber: undefined, subEventId: "3e-prov" })).toBe(true);
  });
});

describe("TeamClubBaseRule (C320 art. 51§6)", () => {
  const player = (id: string) => ({ id, fullName: id }) as unknown as Player;
  const [x, a, b, c] = ["x", "a", "b", "c"].map(player);
  // X is a base player of 1H.
  const otherMeta = [{ competition: { players: [{ id: "x" }] } }];

  const validate = (data: Partial<AssemblyValidationData>) =>
    new TeamClubBaseRule().validate({ otherMeta, ...data } as AssemblyValidationData);

  it("reports a base player of another team as titular", async () => {
    const result = await validate({ single1: a, double2: [x, b] });
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      {
        message: "all.competition.team-assembly.errors.club-base-other-team",
        params: { player: { id: "x", fullName: "x" } },
      },
    ]);
  });

  it("accepts titulars who are no base player of another team", async () => {
    const result = await validate({ single1: a, single2: b, double1: [a, c] });
    expect(result.valid).toBe(true);
  });

  // Badminton Vlaanderen (BAD-454, S4-V5, S4-V26): a substitute only breaks
  // the rule when he actually comes in, which Badman does not know when the
  // line-up is saved. Example: Jan, a base player of 1H, as substitute of 2H.
  it("only warns for a base player of another team as substitute", async () => {
    const result = await validate({ single1: a, subtitudes: [x] });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([
      {
        message: "all.competition.team-assembly.errors.club-base-other-team",
        params: { player: { id: "x", fullName: "x" } },
      },
    ]);
  });
});
