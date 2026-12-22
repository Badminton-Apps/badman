import { Player } from "@badman/backend-database";
import { DisciplineLevels, SubEventTypeEnum } from "@badman/utils";
import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";

export type PlayerSubstituteLevelRuleParams = {
  player: Partial<Player>;
};

type Slot = { player?: Player; discipline: keyof DisciplineLevels };

/**
 * Warns for a substitute who can never come in (C320 art. 53§3): a
 * substitute never has a smaller line-up index than the player he replaces,
 * so one who is stronger than every titular (of the same gender, in a mixed
 * team) in every match they play cannot replace anyone. The line-up index is
 * the ranking on the playing date (`orderLevels`, art. 51§2); lower levels are
 * stronger. Badminton Vlaanderen (BAD-454, S4-V8): a warning.
 */
export class PlayerSubstituteLevelRule extends Rule {
  static override readonly description = "all.rules.team-assembly.player-substitute-level";
  // Only warns, so it can never block (BAD-452).
  static override readonly canBlock = false;

  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const { type, orderLevels, system, subtitudes } = assembly;
    const lowest = system?.amountOfLevels ?? 12;
    const level = (player: Player, discipline: keyof DisciplineLevels) =>
      orderLevels?.get(player.id)?.[discipline] ?? lowest;

    const mixed = type === SubEventTypeEnum.MX;
    const singles: Slot[] = [
      assembly.single1,
      assembly.single2,
      assembly.single3,
      assembly.single4,
    ].map((player) => ({ player, discipline: "single" }));
    const doubles: Slot[] = (["double1", "double2", "double3", "double4"] as const).flatMap(
      (game, i) =>
        (assembly[game] ?? []).map(
          (player): Slot => ({
            player,
            // In a mixed team double 3 and 4 are the mixed doubles.
            discipline: mixed && i >= 2 ? "mix" : "double",
          })
        )
    );
    const slots = [...singles, ...doubles].filter((slot) => !!slot.player);

    const warnings = [] as AssemblyValidationError<PlayerSubstituteLevelRuleParams>[];
    const seen = new Set<string>();

    for (const sub of subtitudes ?? []) {
      if (!sub || seen.has(sub.id)) continue;
      seen.add(sub.id);

      const replaceable = slots.filter(
        (slot) => !mixed || !sub.gender || slot.player?.gender === sub.gender
      );
      if (replaceable.length === 0) continue;

      const canComeIn = replaceable.some(
        (slot) => level(sub, slot.discipline) >= level(slot.player as Player, slot.discipline)
      );
      if (!canComeIn) {
        warnings.push({
          message: "all.competition.team-assembly.warnings.substitute-too-strong",
          params: { player: { id: sub.id, fullName: sub.fullName } },
        });
      }
    }

    return { valid: true, errors: [], warnings };
  }
}
