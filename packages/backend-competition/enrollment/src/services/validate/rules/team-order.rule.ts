import { SubEventTypeEnum, isFirstHigher } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

export class TeamOrderRule extends Rule {
  /**
   * Team numbering is session 2 (BAD-404); until then it warns.
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    // iterate over types of SubEventTypeEnum
    for (const type of Object.values(SubEventTypeEnum)) {
      // get all teams of this type
      const teams = enrollment.teams.filter((team) => team.team?.type === type && team.subEvent);

      // sort teams by teamIndex
      teams.sort((a, b) => (a.teamIndex ?? 0) - (b.teamIndex ?? 0));

      // iterate over teams
      for (const teamEnrollment of teams) {
        if (!teamEnrollment?.team?.id) {
          continue;
        }

        const errors = [] as EnrollmentValidationError[];
        const warnings = [] as EnrollmentValidationError[];

        // find higher teams
        const higherTeams = teams?.filter(
          (t) => (t?.team?.teamNumber ?? 0) < (teamEnrollment?.team?.teamNumber ?? 0)
        );

        for (const higherTeam of higherTeams) {
          const subEventDiff = isFirstHigher(higherTeam.subEvent, teamEnrollment.subEvent);

          // if next team is in a better subEvent->level than the current team and the teamnumber is higher
          if (subEventDiff === "lower") {
            errors.push({
              message: "all.v1.entryTeamDrawer.validation.errors.team-order",
              params: {
                team: higherTeam.team,
              },
            });
          }

          if (
            subEventDiff == "same" &&
            // No index without four base players (BAD-401).
            teamEnrollment.baseIndex != null &&
            higherTeam.baseIndex != null &&
            teamEnrollment.baseIndex < higherTeam.baseIndex
          ) {
            warnings.push({
              message: "all.v1.entryTeamDrawer.validation.errors.team-order-same-subevent",
              params: {
                team: higherTeam.team,
              },
            });
          }
        }

        results.push({
          teamId: teamEnrollment.team.id,
          errors,
          warnings,
          valid: errors.length === 0,
        });
      }
    }

    return results;
  }
}
