import { Player } from "@badman/backend-database";
import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";

export type TeamClubBaseRuleParams = {
  player: Partial<Player>;
};

/**
 * Whether the base players of `other`, another team of the club in the same
 * kind of competition, are barred from the line-up of `lineUp` (C320 art.
 * 51§6, second paragraph): a team with a lower or equal number (standing for
 * the same or a higher division, as team numbers follow strength, art. 22§3),
 * or a team with a higher number in the same division. A team that cannot be
 * found counts as team 0.
 */
export const bindsBasePlayers = (
  lineUp: { teamNumber?: number; subEventId: string },
  other: { teamNumber?: number; subEventId?: string }
) => (other.teamNumber ?? 0) <= (lineUp.teamNumber ?? 0) || other.subEventId == lineUp.subEventId;

/**
 * Checks if the player is not in another base team that is higher than the current team or part of the same subevent
 */
export class TeamClubBaseRule extends Rule {
  static override readonly description = "all.rules.team-assembly.team-club-base";
  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const {
      otherMeta,
      single1,
      single2,
      single3,
      single4,
      double1,
      double2,
      double3,
      double4,
      subtitudes,
    } = assembly;

    const playersError = [
      ...new Set(
        [
          single1,
          single2,
          single3,
          single4,

          ...(double1 ?? []),
          ...(double2 ?? []),
          ...(double3 ?? []),
          ...(double4 ?? []),
        ].filter((p) => p != undefined)
      ),
    ] as Player[];

    const playersWarn = [...new Set([...(subtitudes ?? [])].filter((p) => p != undefined))];

    const errors = [] as AssemblyValidationError<TeamClubBaseRuleParams>[];
    const warnings = [] as AssemblyValidationError<TeamClubBaseRuleParams>[];

    for (const oMeta of otherMeta ?? []) {
      const metaPlayers = (oMeta?.competition?.players?.map((p) => p.id) as string[]) ?? [];
      if (metaPlayers) {
        errors.push(...this.checkGroup(playersError, metaPlayers));
        warnings.push(...this.checkGroup(playersWarn, metaPlayers));
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  }

  private checkGroup(players: Player[], otherPlayers: string[]) {
    const errors = [] as AssemblyValidationError<{
      player: Partial<Player>;
    }>[];
    for (const player of players) {
      if (otherPlayers.includes(player.id)) {
        errors.push({
          message: "all.competition.team-assembly.errors.club-base-other-team",
          params: {
            player: {
              id: player.id,
              fullName: player.fullName,
            },
          },
        });
      }
    }
    return errors;
  }
}
