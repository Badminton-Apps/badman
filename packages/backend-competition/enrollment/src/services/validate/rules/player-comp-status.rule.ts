import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/**
 * Checks if all players have the competition status active
 */
export class PlayerCompStatusRule extends Rule {
  /**
   * A base player must be a competition player (C320 art. 44). Badminton
   * Vlaanderen blocks this once the status comes from Twizzit; Badman does
   * not sync it yet, so it warns (BAD-398, S1-V4 d).
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];

    for (const { basePlayers, teamPlayers, team } of enrollment.teams) {
      if (!team?.id) {
        continue;
      }

      const errors = [] as EnrollmentValidationError[];
      const warnings = [] as EnrollmentValidationError[];

      // If any of the players has competitionPlayer on false, the enrollment is not valid
      for (const player of basePlayers ?? []) {
        if (!player) {
          continue;
        }

        if (!player.player?.competitionPlayer) {
          errors.push({
            message: "all.v1.entryTeamDrawer.validation.errors.comp-status-base",
            params: {
              playerFullName: player.player?.fullName,
              player: { id: player?.id, fullName: player.player?.fullName },
            },
          });
        }
      }

      // If any of the players has competitionPlayer on false, the enrollment is not valid
      for (const player of teamPlayers ?? []) {
        if (!player) {
          continue;
        }

        if (!player.player?.competitionPlayer) {
          warnings.push({
            message: "all.v1.entryTeamDrawer.validation.errors.comp-status-team",
            params: {
              playerFullName: player.player?.fullName,
              player: { id: player?.id, fullName: player.player?.fullName },
            },
          });
        }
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
