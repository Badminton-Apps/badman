import { SubEventTypeEnum } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/**
 * Checks if the min level of the subEvent is not crossed
 */
export class PlayerMinLevelRule extends Rule {
  /**
   * A base player may not be stronger than the division allows without an
   * exception (C320 art. 25§6, 51§6). Badminton Vlaanderen blocks this with
   * a button to request an exception, or warns with the address to request
   * one. Badman has no request button yet, so it warns (BAD-398, S1-V4 g).
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData) {
    const results = [] as RuleResult[];
    for (const { system, team, teamPlayers, basePlayers, subEvent } of enrollment.teams) {
      if (!subEvent?.maxLevel || !team?.id || !system?.amountOfLevels) {
        continue;
      }

      const errors = [] as EnrollmentValidationError[];
      const warnings = [] as EnrollmentValidationError[];

      if (team?.teamNumber != 1) {
        for (const player of basePlayers ?? []) {
          if (
            (player.single ?? system.amountOfLevels) < subEvent.maxLevel &&
            !player.levelException
          ) {
            if (player?.levelExceptionRequested) {
              warnings.push({
                message: "all.v1.entryTeamDrawer.validation.warnings.player-min-level",
                params: {
                  playerFullName: player.player?.fullName,
                  playerRanking: player.single,
                  player: {
                    id: player?.id,
                    fullName: player.player?.fullName,
                    ranking: player.single,
                  },
                  minLevel: subEvent.maxLevel,
                  rankingType: "single",
                },
              });
            } else {
              errors.push({
                message: "all.v1.entryTeamDrawer.validation.errors.player-min-level",
                params: {
                  playerFullName: player.player?.fullName,
                  playerRanking: player.single,
                  player: {
                    id: player?.id,
                    fullName: player.player?.fullName,
                    ranking: player.single,
                  },
                  minLevel: subEvent.maxLevel,
                  rankingType: "single",
                },
              });
            }
          }

          if (
            (player.double ?? system.amountOfLevels) < subEvent.maxLevel &&
            !player.levelException
          ) {
            if (player?.levelExceptionRequested) {
              warnings.push({
                message: "all.v1.entryTeamDrawer.validation.warnings.player-min-level",
                params: {
                  playerFullName: player.player?.fullName,
                  playerRanking: player.double,
                  player: {
                    id: player?.id,
                    fullName: player.player?.fullName,
                    ranking: player.double,
                  },
                  minLevel: subEvent.maxLevel,
                  rankingType: "double",
                },
              });
            } else {
              errors.push({
                message: "all.v1.entryTeamDrawer.validation.errors.player-min-level",
                params: {
                  playerFullName: player.player?.fullName,
                  playerRanking: player.double,
                  player: {
                    id: player?.id,
                    fullName: player.player?.fullName,
                    ranking: player.double,
                  },
                  minLevel: subEvent.maxLevel,
                  rankingType: "double",
                },
              });
            }
          }

          if (
            team?.type === SubEventTypeEnum.MX &&
            (player.mix ?? system.amountOfLevels) < subEvent.maxLevel &&
            !player.levelException
          ) {
            if (player?.levelExceptionRequested) {
              warnings.push({
                message: "all.v1.entryTeamDrawer.validation.warnings.player-min-level",
                params: {
                  playerFullName: player.player?.fullName,
                  playerRanking: player.mix,
                  player: {
                    id: player?.id,
                    fullName: player.player?.fullName,
                    ranking: player.mix,
                  },
                  minLevel: subEvent.maxLevel,
                  rankingType: "mix",
                },
              });
            } else {
              errors.push({
                message: "all.v1.entryTeamDrawer.validation.errors.player-min-level",
                params: {
                  playerFullName: player.player?.fullName,
                  playerRanking: player.mix,
                  player: {
                    id: player?.id,
                    fullName: player.player?.fullName,
                    ranking: player.mix,
                  },
                  minLevel: subEvent.maxLevel,
                  rankingType: "mix",
                },
              });
            }
          }
        }

        for (const player of teamPlayers ?? []) {
          if (
            (player.single ?? system.amountOfLevels) < subEvent.maxLevel &&
            !player.levelException
          ) {
            warnings.push({
              message: player.levelExceptionRequested
                ? "all.v1.teamFormation.errors.player-min-level"
                : "all.v1.entryTeamDrawer.validation.errors.player-min-level",
              params: {
                playerFullName: player.player?.fullName,
                playerRanking: player.single,
                player: {
                  id: player?.id,
                  fullName: player.player?.fullName,
                  ranking: player.single,
                },
                minLevel: subEvent.maxLevel,
                rankingType: "single",
              },
            });
          }

          if (
            (player.double ?? system.amountOfLevels) < subEvent.maxLevel &&
            !player.levelException
          ) {
            warnings.push({
              message: player.levelExceptionRequested
                ? "all.v1.teamFormation.errors.player-min-level"
                : "all.v1.entryTeamDrawer.validation.errors.player-min-level",
              params: {
                playerFullName: player.player?.fullName,
                playerRanking: player.double,
                player: {
                  id: player?.id,
                  fullName: player.player?.fullName,
                  ranking: player.double,
                },
                minLevel: subEvent.maxLevel,
                rankingType: "double",
              },
            });
          }

          if (
            team?.type === SubEventTypeEnum.MX &&
            (player.mix ?? system.amountOfLevels) < subEvent.maxLevel &&
            !player.levelException
          ) {
            warnings.push({
              message: player.levelExceptionRequested
                ? "all.v1.teamFormation.errors.player-min-level"
                : "all.v1.entryTeamDrawer.validation.errors.player-min-level",
              params: {
                playerFullName: player.player?.fullName,
                playerRanking: player.mix,
                player: { id: player?.id, fullName: player.player?.fullName, ranking: player.mix },
                minLevel: subEvent.maxLevel,
                rankingType: "mix",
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
