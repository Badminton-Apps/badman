import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";

export type TeamCompleteRuleParams = {
  /** How many matches have no (or not enough) players. */
  missing: number;
  /** The empty matches, `single1` to `double4`. */
  games: string[];
};

const GAMES = [
  "single1",
  "single2",
  "single3",
  "single4",
  "double1",
  "double2",
  "double3",
  "double4",
] as const;

/**
 * Warns for an incomplete line-up (C320 art. 52§1-§2). A team may play
 * incomplete and loses the lowest matches (art. 56). Badminton Vlaanderen
 * (BAD-454, S4-V7): the club may save it, with a warning. The titular index
 * then counts the maximum for a missing player (`getBestPlayersFromTeam`).
 */
export class TeamCompleteRule extends Rule {
  static override readonly description = "all.rules.team-assembly.team-complete";
  // Only warns, so it can never block (BAD-452).
  static override readonly canBlock = false;

  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const games = GAMES.filter((game) => {
      if (game.startsWith("single")) {
        return !assembly[game];
      }
      const pair = (assembly[game] as unknown[] | undefined)?.filter((p) => !!p) ?? [];
      return pair.length < 2;
    });

    const warnings = [] as AssemblyValidationError<TeamCompleteRuleParams>[];
    if (games.length > 0) {
      warnings.push({
        message: "all.competition.team-assembly.warnings.incomplete",
        params: { missing: games.length, games: [...games] },
      });
    }

    return { valid: true, errors: [], warnings };
  }
}
