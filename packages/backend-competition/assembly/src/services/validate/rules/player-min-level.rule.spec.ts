import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { PlayerMinLevelRule } from "./player-min-level.rule";

/**
 * Who may play in a team below team 1 follows the May ranking (C320 art.
 * 51§1; Badminton Vlaanderen, BAD-407, A4), with best level + 2 for a missing
 * discipline (C700 art. 712, BAD-408).
 */
const lineUp = (mayPlace: Record<string, number | null> | undefined) =>
  ({
    type: SubEventTypeEnum.M,
    system: { amountOfLevels: 12, maxDiffLevels: 2 },
    team: { teamNumber: 2 },
    subEvent: { maxLevel: 7 },
    meta: { competition: { players: [] } },
    single1: {
      id: "p1",
      fullName: "p1",
      rankingPlaces: mayPlace ? [mayPlace] : [],
      rankingLastPlaces: [{ single: 3, double: 3, mix: 3 }],
    } as unknown as Player,
  }) as unknown as AssemblyValidationData;

describe("PlayerMinLevelRule (line-up, BAD-407)", () => {
  it("lets a player play whose May levels are not too strong", async () => {
    // Stronger since May (3), but the May ranking counts.
    expect(
      (await new PlayerMinLevelRule().validate(lineUp({ single: 7, double: 8, mix: 9 }))).valid
    ).toBe(true);
  });

  it("gives a missing discipline best + 2 and reports it when too strong", async () => {
    const place = { single: 4, double: null, mix: null };
    const result = await new PlayerMinLevelRule().validate(lineUp(place));

    expect(result.valid).toBe(false);
    expect(result.errors?.map((e) => e.params)).toEqual([
      expect.objectContaining({
        rankingType: "single",
        player: expect.objectContaining({ ranking: 4 }),
      }),
      expect.objectContaining({
        rankingType: "double",
        player: expect.objectContaining({ ranking: 6 }),
      }),
    ]);
    expect(place.double).toBeNull();
  });

  it("lets a player without a May ranking play", async () => {
    expect((await new PlayerMinLevelRule().validate(lineUp(undefined))).valid).toBe(true);
  });
});
