import { Player } from "@badman/backend-database";
import {
  AssemblyOutput,
  AssemblyValidationData,
  AssemblyValidationError,
  OtherLineUp,
} from "../../../models";
import { Rule } from "./_rule.base";

/**
 * Below this gap between the start times a player cannot play both
 * encounters: Badminton Vlaanderen (BAD-454, S4-V8).
 */
export const OTHER_LINE_UP_MIN_GAP_MS = 2.5 * 60 * 60 * 1000;

export type PlayerOtherLineUpRuleParams = {
  player: Partial<Player>;
  /** The club's team on the other line-up. */
  team: OtherLineUp["team"];
  encounter: {
    id: string;
    /** ISO instant of the planned start. */
    date: string;
    /** Start time in Brussels, `HH:mm`. */
    time: string;
    home?: OtherLineUp["home"];
    away?: OtherLineUp["away"];
  };
};

/**
 * A player who takes part in two encounters at the same time loses all his
 * matches (C320 art. 53§5, 73-74), but Badman does not know when an encounter
 * ends. Badminton Vlaanderen (BAD-454, S4-V8): a player, titular or
 * substitute, on two line-ups of the same day with less than 2h30 between the
 * start times gives an error; 2h30 or more gives a warning. Saving is not
 * refused (S4-V27): the line-up is saved and shows the error.
 */
export class PlayerOtherLineUpRule extends Rule {
  static override readonly description = "all.rules.team-assembly.player-other-line-up";

  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const errors = [] as AssemblyValidationError<PlayerOtherLineUpRuleParams>[];
    const warnings = [] as AssemblyValidationError<PlayerOtherLineUpRuleParams>[];

    const start = assembly.encounter?.date ? new Date(assembly.encounter.date).getTime() : NaN;
    if (Number.isNaN(start)) {
      return { valid: true, errors, warnings };
    }

    const players = new Map<string, Player>();
    for (const p of [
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
      if (p) players.set(p.id, p);
    }

    for (const other of assembly.otherLineUps ?? []) {
      const gap = Math.abs(other.date.getTime() - start);
      const target = gap < OTHER_LINE_UP_MIN_GAP_MS ? errors : warnings;
      const message =
        gap < OTHER_LINE_UP_MIN_GAP_MS
          ? "all.competition.team-assembly.errors.player-other-line-up"
          : "all.competition.team-assembly.warnings.player-other-line-up";

      for (const playerId of new Set(other.playerIds)) {
        const player = players.get(playerId);
        if (!player) continue;
        target.push({
          message,
          params: {
            player: { id: player.id, fullName: player.fullName },
            team: other.team,
            encounter: {
              id: other.encounterId,
              date: other.date.toISOString(),
              time: other.time,
              home: other.home,
              away: other.away,
            },
          },
        });
      }
    }

    return { valid: errors.length === 0, errors, warnings };
  }
}
