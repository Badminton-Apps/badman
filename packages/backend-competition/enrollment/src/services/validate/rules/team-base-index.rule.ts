import { EnrollmentValidationData, RuleResult, EnrollmentValidationError } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

export class TeamBaseIndexRule extends Rule {
  /**
   * Team index rules are session 2 (BAD-401 to BAD-404); until then they
   * warn.
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    for (const { team, teamIndex, baseIndex, previousSeasonTeam } of enrollment.teams) {
      if (!team?.id) {
        continue;
      }

      const errors = [] as EnrollmentValidationError[];
      const warning = [] as EnrollmentValidationError[];
      let teamValid = true;
      if (team?.teamNumber != 1 && (teamIndex ?? 0) < (baseIndex ?? 0)) {
        teamValid = true;
        warning.push({
          message: "all.v1.entryTeamDrawer.validation.errors.team-index",
          params: {
            teamIndex,
            baseIndex,
          },
        });
      }

      if (
        team?.teamNumber == 1 &&
        previousSeasonTeam?.entry?.standing?.faller &&
        (teamIndex ?? 0) < (baseIndex ?? 0)
      ) {
        teamValid = false;
        errors.push({
          message: "all.v1.entryTeamDrawer.validation.errors.first-team-index",
        });
      }

      results.push({
        teamId: team.id,
        warnings: warning,
        errors: errors,
        valid: teamValid,
      });
    }

    return results;
  }
}
