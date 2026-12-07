import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

export class TeamSubEventRule extends Rule {
  /**
   * Every team is enrolled in a sub-event.
   */
  readonly onSubmit: SubmitBehaviour = "block";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    for (const { subEvent, team } of enrollment.teams) {
      if (!team?.id) {
        continue;
      }
      const errors = [] as EnrollmentValidationError[];
      if (!subEvent) {
        errors.push({
          message: "all.v1.entryTeamDrawer.validation.errors.no-subevent",
        });
      }

      results.push({
        teamId: team.id,
        errors,
        valid: errors.length === 0,
      });
    }

    return results;
  }
}
