import { Player } from "@badman/backend-database";
import { competitionLevels, Ranking, SubEventTypeEnum } from "@badman/utils";
import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";

export type PlayerMinLevelRuleParams = {
  player: Partial<Player> & { ranking: number };
  minLevel: number;
  rankingType: Ranking;
};

/**
 * Checks if the player isn't better than the max allowed level of the subevent
 *
 * If the player has a level exception, the player is allowed to be better than the max level
 *
 * Uses the May ranking (C320 art. 51§1; Badminton Vlaanderen, BAD-407, A4),
 * `rankingPlaces[0]`, with the C700 fallback for a missing discipline
 * (`competitionLevels`, BAD-408).
 */
export class PlayerMinLevelRule extends Rule {
  static override readonly description = "all.rules.team-assembly.player-min-level";
  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const {
      system,
      team,
      meta,
      single1,
      single2,
      single3,
      single4,
      double1,
      double2,
      double3,
      double4,
      subtitudes,
      type,
      subEvent,
    } = assembly;

    const errors = [] as AssemblyValidationError<PlayerMinLevelRuleParams>[];
    let valid = true;

    if (!system?.amountOfLevels) {
      throw new Error("System has no amount of levels");
    }

    // A division without a maximum level (synced divisions, among them the
    // national ones) has nothing to check here. Throwing would fail the whole
    // line-up check for every team in it (BAD-457).
    const maxLevel = subEvent?.maxLevel;
    if (!maxLevel) {
      return { valid: true, errors: [] };
    }

    if (team?.teamNumber != 1) {
      const uniquePlayers = new Set([
        single1,
        single2,
        single3,
        single4,
        ...(double1 ?? []),
        ...(double2 ?? []),
        ...(double3 ?? []),
        ...(double4 ?? []),

        ...(subtitudes ?? []),
      ]);

      for (const player of uniquePlayers) {
        const ranking = player?.rankingPlaces?.[0];

        if (!ranking) {
          continue;
        }

        const metaPlayer = meta?.competition?.players.find((p) => p.id === player.id);
        // New values: the place itself is shared through the player cache.
        const levels = competitionLevels(ranking, system);

        if (levels.single < maxLevel && !metaPlayer?.levelException) {
          valid = false;
          errors.push({
            message: "all.competition.team-assembly.errors.player-min-level",
            params: {
              player: {
                id: player?.id,
                fullName: player.fullName,
                ranking: levels.single,
              },
              minLevel: maxLevel,
              rankingType: "single",
            },
          });
        }

        if (levels.double < maxLevel && !metaPlayer?.levelException) {
          valid = false;
          errors.push({
            message: "all.competition.team-assembly.errors.player-min-level",
            params: {
              player: {
                id: player?.id,
                fullName: player.fullName,
                ranking: levels.double,
              },
              minLevel: maxLevel,
              rankingType: "double",
            },
          });
        }

        if (type === SubEventTypeEnum.MX && levels.mix < maxLevel && !metaPlayer?.levelException) {
          valid = false;
          errors.push({
            message: "all.competition.team-assembly.errors.player-min-level",
            params: {
              player: {
                id: player?.id,
                fullName: player.fullName,
                ranking: levels.mix,
              },
              minLevel: maxLevel,
              rankingType: "mix",
            },
          });
        }
      }
    }

    return {
      valid,
      errors,
    };
  }
}
