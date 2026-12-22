import { Club, membershipsToPlayFor, Player } from "@badman/backend-database";
import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";

export type PlayerClubRuleParams = {
  player: Partial<Player>;
  club?: Partial<Club>;
  activeClub?: Partial<Club>;
};

/**
 * Every player on the line-up, titular or substitute, is a member of the
 * team's club on the day of the encounter, or transferred or loaned to it
 * (C320 art. 44§1, 52§4; S1-V12). Which memberships count is
 * `membershipsToPlayFor`, the same as at enrollment (BAD-400).
 *
 * A warning, not an error: memberships do not come from Twizzit yet, and many
 * are entered after the player's first encounter (BAD-460). Nothing is
 * checked without an encounter date or loaded memberships.
 */
export class PlayerClubRule extends Rule {
  static override readonly description = "all.rules.team-assembly.player-club";
  // Only warns until memberships come from Twizzit (BAD-460, docs/tech-debt.md); it can be made
  // blocking once it reports errors (BAD-453).
  static override readonly canBlock = false;

  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const { club, encounter, memberships } = assembly;
    const warnings = [] as AssemblyValidationError<PlayerClubRuleParams>[];
    const date = encounter?.date;

    if (!club?.id || !date || !memberships) {
      return { valid: true, warnings };
    }

    const players = new Map<string, Player>();
    for (const player of [
      assembly.single1,
      assembly.single2,
      assembly.single3,
      assembly.single4,
      ...(assembly.double1 ?? []),
      ...(assembly.double2 ?? []),
      ...(assembly.double3 ?? []),
      ...(assembly.double4 ?? []),
      ...(assembly.subtitudes ?? []),
    ]) {
      if (player?.id) players.set(player.id, player);
    }

    for (const player of players.values()) {
      const allowed = membershipsToPlayFor(memberships.get(player.id) ?? [], date);
      const playerParams = { id: player.id, fullName: player.fullName };

      if (allowed.length === 0) {
        warnings.push({
          message: "all.competition.team-assembly.warnings.player-club-none",
          params: { player: playerParams },
        });
      } else if (!allowed.some((m) => m.clubId === club.id)) {
        const activeClub = allowed[0].club;
        warnings.push({
          message: "all.competition.team-assembly.warnings.player-club",
          params: {
            player: playerParams,
            club: { id: club.id, name: club.name },
            activeClub: { id: activeClub?.id ?? allowed[0].clubId, name: activeClub?.name },
          },
        });
      }
    }

    return { valid: true, warnings };
  }
}
