import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";

export type TeamSubeventIndexRuleParams = {
  teamIndex: number;
  /** The lower limit of the division. */
  minIndex: number;
  /** The same, for the message where the base index is the limit. */
  divisionMinIndex: number;
  /** Team 1's base index; the limit when it is stronger (51§7). */
  baseIndex?: number;
  maxIndex?: number;
};
/**
 * The line-up of team 1 may not be stronger than the lower limit of its
 * division (C320 art. 51§6), or than its base index when that is stronger
 * than the lower limit (art. 51§7), whether or not the team was promoted or
 * relegated (Badminton Vlaanderen, BAD-402, S2-V15). Other teams are checked
 * against their base index (team-base-index).
 */
export class TeamSubeventIndexRule extends Rule {
  static override readonly description = "all.rules.team-assembly.team-subevent-index";
  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const { teamIndex, subEvent, team, meta } = assembly;

    if (team?.teamNumber !== 1) {
      return {
        valid: true,
      };
    }

    // A division without a lower limit (national or untyped events) has no
    // C320 limits to check.
    const minIndex = subEvent?.minBaseIndex;
    if (!minIndex) {
      return { valid: true };
    }
    // A lower index is a stronger team. A base index of 0 is no index.
    const stored = meta?.competition?.teamIndex;
    const baseIndex = stored != null && stored > 0 ? stored : undefined;
    const limit = baseIndex != null ? Math.min(minIndex, baseIndex) : minIndex;

    if ((teamIndex ?? 0) < limit) {
      return {
        valid: false,
        errors: [
          {
            // 51§7: the base index is the limit; 51§6: the division's.
            message:
              limit < minIndex
                ? "all.competition.team-assembly.errors.team-to-strong-base"
                : "all.competition.team-assembly.errors.team-to-strong",
            params: {
              teamIndex: teamIndex,
              minIndex,
              divisionMinIndex: minIndex,
              baseIndex,
              maxIndex: subEvent?.maxBaseIndex,
            },
          },
        ] as AssemblyValidationError<TeamSubeventIndexRuleParams>[],
      };
    }

    return {
      valid: true,
    };
  }
}
