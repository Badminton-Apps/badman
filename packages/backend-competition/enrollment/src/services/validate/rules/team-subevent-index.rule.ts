import { EnrollmentValidationData, RuleResult, EnrollmentValidationError } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

export class TeamSubeventIndexRule extends Rule {
  /**
   * Division limits are session 2 (BAD-402); until then they warn.
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    for (const { baseIndex, subEvent, team, previousSeasonTeam } of enrollment.teams) {
      if (!team?.id || !subEvent || !subEvent?.minBaseIndex || !subEvent?.maxBaseIndex) {
        continue;
      }
      // No index without four base players (BAD-401); the base player rules
      // flag that team.
      if (baseIndex == null) {
        results.push({ teamId: team.id, errors: [], warnings: [], valid: true });
        continue;
      }

      const errors = [] as EnrollmentValidationError[];
      const warnings = [] as EnrollmentValidationError[];
      if (baseIndex < subEvent?.minBaseIndex && !previousSeasonTeam?.entry?.standing?.faller) {
        errors.push({
          message: "all.v1.entryTeamDrawer.validation.errors.team-to-strong",
          params: {
            baseIndex,
            minIndex: subEvent?.minBaseIndex,
          },
        });
      }

      if (baseIndex > subEvent?.maxBaseIndex && !previousSeasonTeam?.entry?.standing?.riser) {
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
