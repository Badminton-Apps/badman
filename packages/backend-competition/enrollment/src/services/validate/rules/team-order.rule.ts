import { SubEventTypeEnum, isFirstHigher } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/**
 * The team numbers follow C320 art. 22§3: per kind of team from the highest
 * division down, national, Liga and provincial as one whole, so the club's
 * national (mixed) teams come first (Badminton Vlaanderen, BAD-404, S2-V13).
 * In one division the stronger team (lower base index) has the lower number
 * (S2-V14). The wizard numbers the teams this way itself, with teams in an
 * event without a competition type last.
 */
export class TeamOrderRule extends Rule {
  /**
   * Warns: Badminton Vlaanderen may still renumber teams, for example when
   * base players change after the enrollment (BAD-424).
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

          // A division of an event without a competition type (youth,
          // recreational) has no place among the others: the wizard numbers
          // it after them, so only compare it with divisions like it.
          const comparable =
            !!higherTeam.subEvent?.eventCompetition?.type ===
            !!teamEnrollment.subEvent?.eventCompetition?.type;

          if (
            subEventDiff == "same" &&
            comparable &&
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
