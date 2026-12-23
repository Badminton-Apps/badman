import { SubEventTypeEnum } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationTeam } from "../../../models";
import { PlayerMinLevelRule } from "./player-min-level.rule";

/**
 * A base player may not be stronger than the division's maximum level
 * without an exception (C320 art. 25§6, 51§6). A missing level counts as the
 * player's best level plus two, like everywhere else (C700 art. 712, BAD-408).
 */
const validate = async (player: object, type = SubEventTypeEnum.M) => {
  const team: EnrollmentValidationTeam = {
    team: { id: "team-2", teamNumber: 2, type },
    system: { amountOfLevels: 12, maxDiffLevels: 2 },
    subEvent: { maxLevel: 6 },
    basePlayers: [{ id: "p1", player: { fullName: "A Player" }, ...player }],
  } as unknown as EnrollmentValidationTeam;
  const [result] = await new PlayerMinLevelRule().validate({
    teams: [team],
  } as unknown as EnrollmentValidationData);
  return [...(result.errors ?? []), ...(result.warnings ?? [])].map(
    (e) => (e.params as { rankingType: string }).rankingType
  );
};

describe("PlayerMinLevelRule (BAD-408)", () => {
  it("flags each discipline stronger than the division allows", async () => {
    expect(await validate({ single: 4, double: 7 })).toEqual(["single"]);
  });

  it("counts a missing discipline as the best level plus two, not 12", async () => {
    // Single 3: double counts as 5, also stronger than the maximum 6.
    expect(await validate({ single: 3, double: null })).toEqual(["single", "double"]);
  });

  it("accepts a player at the division's maximum level", async () => {
    expect(await validate({ single: 6, double: 6 })).toEqual([]);
  });
});
