import { sortTeams } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/**
 * Checks if a player is in the basePlayers array of 2 teams of the same type
 */
export class PlayerBaseRule extends Rule {
  /**
   * A player is a base player of one team per kind of competition (C320 art.
   * 50§3): blocks (BAD-398, S1-V4 f).
   */
  readonly onSubmit: SubmitBehaviour = "block";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];
    const sortedTeamsByTeamNumberAndType = enrollment.teams.sort((a, b) =>
      sortTeams(a.team, b.team)
    );

    for (const {
      basePlayers,
      backupPlayers,
      teamPlayers,
      team,
      subEvent,
    } of sortedTeamsByTeamNumberAndType) {
      if (!team?.id) {
        continue;
      }

      const otherTeams = sortedTeamsByTeamNumberAndType.filter((t) => {
        return (
          t.team?.id != team.id &&
          t.team?.type === team.type &&
          (t.subEvent?.levelWithModifier ?? 0) <= (subEvent?.levelWithModifier ?? 0) &&
          t.subEvent?.eventType === subEvent?.eventType
        );
      });

      const errors = [] as EnrollmentValidationError[];
      const warnings = [] as EnrollmentValidationError[];

      if (otherTeams.length === 0) {
        continue;
      }

      for (const player of basePlayers ?? []) {
        if (!player.id || !team?.type) {
          continue;
        }

        for (const otherTeam of otherTeams) {
          if (otherTeam.basePlayers?.find((p) => p.id === player.id)) {
            errors.push({
              message: "all.v1.entryTeamDrawer.validation.errors.base-other-team",
              params: {
                playerFullName: player.player?.fullName,
                player: { id: player.player?.id, fullName: player.player?.fullName },
                teamId: team?.id,
              },
            });
          }
        }
      }

      for (const player of [...(teamPlayers ?? []), ...(backupPlayers ?? [])]) {
        if (!player.id || !team?.type) {
          continue;
        }

        for (const otherTeam of otherTeams) {
          if (otherTeam.basePlayers?.find((p) => p.id === player.id)) {
            warnings.push({
              message: "all.v1.entryTeamDrawer.validation.warnings.base-other-team",
              params: {
                playerFullName: player.player?.fullName,
                player: { id: player.player?.id, fullName: player.player?.fullName },
                teamId: team?.id,
              },
            });
          }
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
