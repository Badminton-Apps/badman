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

/**
 * Except in team 1, nobody may play whose enrollment level is stronger than
 * the maximum of the division, in a discipline that counts for the encounter
 * (C320 art. 51§6, 25§6, 55§2): single and double, plus mixed in a mixed
 * encounter. A granted exception lifts this.
 *
 * Example: team 2 in 2e provinciale heren, maximum level 4.
 */
describe("PlayerMinLevelRule (C320 art. 51§6, 55§2)", () => {
  type Place = { single: number; double: number; mix: number };
  const divisionLineUp = (
    may: Place,
    options: { teamNumber?: number; type?: SubEventTypeEnum; levelException?: boolean } = {}
  ) =>
    ({
      type: options.type ?? SubEventTypeEnum.M,
      system: { amountOfLevels: 12, maxDiffLevels: 2 },
      team: { teamNumber: options.teamNumber ?? 2 },
      subEvent: { maxLevel: 4 },
      meta: {
        competition: { players: [{ id: "p1", levelException: options.levelException }] },
      },
      single1: { id: "p1", fullName: "p1", rankingPlaces: [may] } as unknown as Player,
    }) as unknown as AssemblyValidationData;
  const validate = (data: AssemblyValidationData) => new PlayerMinLevelRule().validate(data);

  it("lets a player at the maximum level play", async () => {
    expect((await validate(divisionLineUp({ single: 4, double: 5, mix: 5 }))).valid).toBe(true);
  });

  it("reports a player stronger than the maximum level", async () => {
    const result = await validate(divisionLineUp({ single: 3, double: 5, mix: 5 }));
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      expect.objectContaining({
        message: "all.competition.team-assembly.errors.player-min-level",
        params: expect.objectContaining({ minLevel: 4, rankingType: "single" }),
      }),
    ]);
  });

  it("lets a player with an exception play", async () => {
    const data = divisionLineUp({ single: 3, double: 5, mix: 5 }, { levelException: true });
    expect((await validate(data)).valid).toBe(true);
  });

  it("lets anyone play in team 1", async () => {
    const data = divisionLineUp({ single: 1, double: 1, mix: 1 }, { teamNumber: 1 });
    expect((await validate(data)).valid).toBe(true);
  });

  it("checks the mixed level only in a mixed encounter", async () => {
    const strongMix = { single: 5, double: 5, mix: 3 };
    expect((await validate(divisionLineUp(strongMix))).valid).toBe(true);

    const result = await validate(divisionLineUp(strongMix, { type: SubEventTypeEnum.MX }));
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]?.params).toMatchObject({ rankingType: "mix" });
  });
});

/**
 * A division without a maximum level (synced divisions, among them the
 * national ones) has nothing to check. Before BAD-457 the rule threw, and the
 * whole line-up check failed for every team in that division.
 */
describe("PlayerMinLevelRule without a maximum level (BAD-457)", () => {
  const withoutMax = (teamNumber: number) =>
    ({
      type: SubEventTypeEnum.M,
      system: { amountOfLevels: 12, maxDiffLevels: 2 },
      team: { teamNumber },
      subEvent: { maxLevel: undefined },
      meta: { competition: { players: [] } },
      single1: {
        id: "p1",
        fullName: "p1",
        rankingPlaces: [{ single: 1, double: 1, mix: 1 }],
      } as unknown as Player,
    }) as unknown as AssemblyValidationData;

  it.each([1, 2])("reports nothing for team %i", async (teamNumber) => {
    const result = await new PlayerMinLevelRule().validate(withoutMax(teamNumber));

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });
});
