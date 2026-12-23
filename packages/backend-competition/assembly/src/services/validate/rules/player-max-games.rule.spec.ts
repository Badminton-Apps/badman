import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { PlayerMaxGamesRule } from "./player-max-games.rule";

/**
 * A player plays at most 3 matches (C320 art. 52§6, 52§8): in men's and
 * women's encounters 1 single and 2 doubles, in mixed encounters 1 single,
 * 1 double and 1 mixed double.
 */
const player = (id: string) => ({ id, fullName: id }) as unknown as Player;

const p = player("p");
const [a, b, c, d] = ["a", "b", "c", "d"].map(player);

const validate = (data: Partial<AssemblyValidationData>) =>
  new PlayerMaxGamesRule().validate({ type: SubEventTypeEnum.M, ...data });

describe("PlayerMaxGamesRule (C320 art. 52§6, 52§8)", () => {
  it("lets a player play 1 single and 2 doubles", async () => {
    const result = await validate({ single1: p, double1: [p, a], double2: [p, b] });
    expect(result.valid).toBe(true);
  });

  it("reports a third double", async () => {
    const result = await validate({
      single1: p,
      double1: [p, a],
      double2: [p, b],
      double3: [p, c],
    });
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({
        message: "all.competition.team-assembly.errors.player-max-double-games",
        params: { player: { id: "p", fullName: "p" }, max: 2 },
      }),
    ]);
  });

  it("reports a second single", async () => {
    const result = await validate({ single1: p, single2: p });
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: "all.competition.team-assembly.errors.player-max-single-games",
      params: { player: { id: "p" }, max: 1 },
    });
  });

  it("reports a second mixed double in a mixed encounter", async () => {
    const result = await validate({
      type: SubEventTypeEnum.MX,
      double3: [p, c],
      double4: [p, d],
    });
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]).toMatchObject({
      message: "all.competition.team-assembly.errors.player-max-mix-games",
      params: { player: { id: "p" }, max: 1 },
    });
  });

  it("lets a player play 1 single, 1 double and 1 mixed double in a mixed encounter", async () => {
    const result = await validate({
      type: SubEventTypeEnum.MX,
      single1: p,
      double1: [p, a],
      double3: [p, c],
    });
    expect(result.valid).toBe(true);
  });
});
