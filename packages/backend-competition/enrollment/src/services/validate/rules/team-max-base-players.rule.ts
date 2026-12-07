import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/** C320 art. 50§2: a team enrolls with four base players. */
const BASE_PLAYERS_PER_TEAM = 4;

export class TeamMaxBasePlayersRule extends Rule {
  /**
   * A team has four base players (C320 art. 50§2): blocks (BAD-398, S1-V4
   * a).
   */
  readonly onSubmit: SubmitBehaviour = "block";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    for (const { subEvent, basePlayers, team } of enrollment.teams) {
      if (!team?.id) {
        continue;
      }

      const amountOfBasePlayers =
        subEvent?.eventCompetition?.meta?.amountOfBasePlayers || BASE_PLAYERS_PER_TEAM;

      const errors = [] as EnrollmentValidationError[];
      if (amountOfBasePlayers < (basePlayers?.length ?? 0)) {
        errors.push({
          message: "all.v1.entryTeamDrawer.validation.errors.too-many-base-players",
          params: {
            amountOfBasePlayers,
          },
        });
      }

      if (amountOfBasePlayers > (basePlayers?.length ?? 0)) {
        errors.push({
          message: "all.v1.entryTeamDrawer.validation.errors.too-few-base-players",
          params: {
            amountOfBasePlayers,
          },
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
