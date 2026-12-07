import { SubEventCompetition } from "@badman/backend-database";
import { LevelType, SubEventTypeEnum } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationTeam } from "../../../models";
import { TeamOrderRule } from "./team-order.rule";

/**
 * Team numbering (C320 art. 22§3) with the answers of Badminton Vlaanderen
 * (BAD-404, 2026-11-27): a club's teams of one kind are numbered from the
 * highest division down, national, Liga and provincial as one whole (S2-V13);
 * in one division the stronger team gets the lower number (S2-V14).
 */
const ORDER = "all.v1.entryTeamDrawer.validation.errors.team-order";
const SAME_DIVISION = "all.v1.entryTeamDrawer.validation.errors.team-order-same-subevent";

const division = (type: LevelType, level: number | null) =>
  ({ eventCompetition: { type }, level }) as unknown as SubEventCompetition;
const NATIONAL = division(LevelType.NATIONAL, null);
const LIGA_2 = division(LevelType.LIGA, 2);
const PROV_1 = division(LevelType.PROV, 1);
const PROV_2 = division(LevelType.PROV, 2);

const team = (
  id: string,
  teamNumber: number,
  subEvent: SubEventCompetition,
  baseIndex: number,
  type = SubEventTypeEnum.MX
): EnrollmentValidationTeam => ({
  team: { id, teamNumber, type },
  subEvent,
  baseIndex,
  teamIndex: baseIndex,
});

const messages = async (teams: EnrollmentValidationTeam[]) => {
  const results = await new TeamOrderRule().validate({
    teams,
    season: 2026,
  } as unknown as EnrollmentValidationData);
  return Object.fromEntries(
    results.map((r) => [
      r.teamId,
      [...(r.errors ?? []), ...(r.warnings ?? [])].map((e) => e.message),
    ])
  );
};

describe("TeamOrderRule (BAD-404)", () => {
  it("accepts a national team 1, then 2G in 2e Liga and 3G in 1e provinciale (S2-V13)", async () => {
    expect(
      await messages([
        team("national", 1, NATIONAL, 90),
        team("liga", 2, LIGA_2, 80),
        team("prov", 3, PROV_1, 70),
      ])
    ).toEqual({ national: [], liga: [], prov: [] });
  });

  it("flags a Flemish team numbered before the national team", async () => {
    const result = await messages([team("liga", 1, LIGA_2, 80), team("national", 2, NATIONAL, 90)]);
    expect(result.national).toEqual([ORDER]);
  });

  it("warns when the weaker team in one division has the lower number (S2-V14)", async () => {
    // Two men's teams in 2e provinciale with base index 50 and 46.
    const result = await messages([
      team("i50", 1, PROV_2, 50, SubEventTypeEnum.M),
      team("i46", 2, PROV_2, 46, SubEventTypeEnum.M),
    ]);
    expect(result.i46).toEqual([SAME_DIVISION]);
    expect(result.i50).toEqual([]);
  });

  it("accepts the stronger team first in one division (S2-V14)", async () => {
    const result = await messages([
      team("i46", 1, PROV_2, 46, SubEventTypeEnum.M),
      team("i50", 2, PROV_2, 50, SubEventTypeEnum.M),
    ]);
    expect(result).toEqual({ i46: [], i50: [] });
  });

  it("accepts a team in an event without a competition type after a stronger-numbered Liga team", async () => {
    // A recreational men's team (index 40) numbered after a 2e Liga team
    // (index 60), as the wizard numbers them.
    const recreational = division(undefined as unknown as LevelType, null);
    const result = await messages([
      team("liga", 1, LIGA_2, 60, SubEventTypeEnum.M),
      team("recreational", 2, recreational, 40, SubEventTypeEnum.M),
    ]);
    expect(result).toEqual({ liga: [], recreational: [] });
  });
});
