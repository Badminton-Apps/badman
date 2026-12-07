import { SubEventCompetition } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationTeam } from "../../../models";
import { TeamBaseIndexRule } from "./team-base-index.rule";
import { TeamOrderRule } from "./team-order.rule";
import { TeamSubeventIndexRule } from "./team-subevent-index.rule";

/**
 * A team only has an index once it has its four base players (C320 art. 50§2,
 * 51§4; BAD-401). Without one the index rules have nothing to compare: the
 * base player rules already block that team. Before BAD-401 a missing player
 * counted as a 24 or 36 point penalty, so an index always existed.
 */
const subEvent = { id: "sub-1", level: 1, minBaseIndex: 40, maxBaseIndex: 80 };

const team = (
  teamNumber: number,
  indexes: { baseIndex?: number; teamIndex?: number }
): EnrollmentValidationTeam => ({
  team: { id: `team-${teamNumber}`, teamNumber, type: SubEventTypeEnum.M },
  subEvent: subEvent as unknown as SubEventCompetition,
  ...indexes,
});

const data = (...teams: EnrollmentValidationTeam[]) =>
  ({ teams, season: 2026 }) as unknown as EnrollmentValidationData;

const messages = (results: { warnings?: { message: string }[]; errors: { message: string }[] }[]) =>
  results.flatMap((r) => [...(r.warnings ?? []), ...r.errors].map((e) => e.message));

describe("index rules without an index (BAD-401)", () => {
  it("TeamBaseIndexRule compares only when both indexes are known", async () => {
    const results = await new TeamBaseIndexRule().validate(data(team(2, { baseIndex: 52 })));
    expect(messages(results)).toEqual([]);
  });

  it("TeamBaseIndexRule still warns when the team index is below the base index", async () => {
    const results = await new TeamBaseIndexRule().validate(
      data(team(2, { baseIndex: 52, teamIndex: 50 }))
    );
    expect(messages(results)).toEqual(["all.v1.entryTeamDrawer.validation.errors.team-index"]);
  });

  it("TeamSubeventIndexRule skips a team without a base index", async () => {
    const results = await new TeamSubeventIndexRule().validate(data(team(1, {})));
    expect(messages(results)).toEqual([]);
  });

  it("TeamSubeventIndexRule still flags a base index below the division minimum", async () => {
    const results = await new TeamSubeventIndexRule().validate(data(team(1, { baseIndex: 30 })));
    expect(messages(results)).toEqual(["all.v1.entryTeamDrawer.validation.errors.team-to-strong"]);
  });

  it("TeamOrderRule compares base indexes only when both are known", async () => {
    const results = await new TeamOrderRule().validate(
      data(team(1, { baseIndex: 60 }), team(2, {}))
    );
    expect(messages(results)).toEqual([]);
  });
});
