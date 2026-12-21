import { isFirstHigher } from "@badman/utils";
import {
  EnrollmentValidationData,
  EnrollmentValidationError,
  EnrollmentValidationTeam,
  RuleResult,
} from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/**
 * Whether the division limits do not apply to a team: it was promoted or
 * relegated last season and enrolls in a higher or lower division
 * accordingly. Promotion and relegation take priority over the limits in both
 * directions (C320 art. 25§5; Badminton Vlaanderen, BAD-402, S2-V5). Clients
 * show a lock for such a team. A riser that stays, or a faller that enrolls
 * higher, keeps the limits.
 */
export function divisionLimitsExempt(team: EnrollmentValidationTeam): boolean {
  const entry = team.previousSeasonTeam?.entry;
  const standing = entry?.standing;
  if (!team.subEvent || !entry?.subEventCompetition || !(standing?.riser || standing?.faller)) {
    return false;
  }
  const moved = isFirstHigher(team.subEvent, entry.subEventCompetition);
  return standing.riser ? moved === "better" : moved === "lower";
}

export class TeamSubeventIndexRule extends Rule {
  /**
   * Warns until the rule for teams carried over from last season is decided
   * (BAD-402, S2-V4): they keep their division whatever their index.
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    for (const enrollmentTeam of enrollment.teams) {
      const { baseIndex, subEvent, team } = enrollmentTeam;
      // A division without limits (national or untyped events) is not
      // checked; a missing limit is not checked on its own.
      if (!team?.id || !subEvent || (!subEvent.minBaseIndex && !subEvent.maxBaseIndex)) {
        continue;
      }
      // No index without four base players (BAD-401; the base player rules
      // flag that team), or a promoted or relegated team (S2-V5).
      if (baseIndex == null || divisionLimitsExempt(enrollmentTeam)) {
        results.push({ teamId: team.id, errors: [], warnings: [], valid: true });
        continue;
      }

      const errors = [] as EnrollmentValidationError[];
      const warnings = [] as EnrollmentValidationError[];
      // The limits belong to the division (S2-V7).
      if (subEvent.minBaseIndex && baseIndex < subEvent.minBaseIndex) {
        errors.push({
          message: "all.v1.entryTeamDrawer.validation.errors.team-to-strong",
          params: {
            baseIndex,
            minIndex: subEvent?.minBaseIndex,
          },
        });
      }

      if (subEvent.maxBaseIndex && baseIndex > subEvent.maxBaseIndex) {
        errors.push({
          message: "all.v1.entryTeamDrawer.validation.errors.team-to-week",
          params: {
            baseIndex,
            maxIndex: subEvent?.maxBaseIndex,
          },
        });
      }

      results.push({
        teamId: team.id,
        errors,
        warnings,
        valid: errors.length === 0,
      });
    }

    return results;
  }
}
