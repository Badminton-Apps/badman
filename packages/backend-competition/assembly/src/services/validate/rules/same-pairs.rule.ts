import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";

export type SamePairsRuleParams = {
  game1: string;
  game2: string;
};

/** A pair as a key that ignores the order of its players, or none when incomplete. */
const pairKey = (ids: unknown[] | undefined) =>
  ids?.length === 2 && ids.every((id) => typeof id === "string" && id.length > 0)
    ? [...(ids as string[])].sort().join("+")
    : undefined;

/**
 * In men's and women's encounters two matches between the same pairs of both
 * teams are not allowed (C320 art. 75§5). Match i is pair i of one team
 * against pair i of the other, so this happens when both teams field the same
 * pair in the same two doubles.
 *
 * A warning, never an error: the referee swaps the visitors' pairs at the
 * start time. Only checked once the opponent saved a line-up
 * (`opponentDoubles`; BAD-461).
 */
export class SamePairsRule extends Rule {
  static override readonly description = "all.rules.team-assembly.same-pairs";
  // Only warns, so it can never block (BAD-452).
  static override readonly canBlock = false;

  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const { type, opponentDoubles } = assembly;
    const warnings = [] as AssemblyValidationError<SamePairsRuleParams>[];

    if ((type !== SubEventTypeEnum.M && type !== SubEventTypeEnum.F) || !opponentDoubles) {
      return { valid: true, warnings };
    }

    const own = [assembly.double1, assembly.double2, assembly.double3, assembly.double4].map(
      (pair) => pairKey(pair?.map((player) => player?.id))
    );
    const opponent = [0, 1, 2, 3].map((i) => pairKey(opponentDoubles[i]));

    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        if (own[i] && own[i] === own[j] && opponent[i] && opponent[i] === opponent[j]) {
          warnings.push({
            message: "all.competition.team-assembly.warnings.same-pairs",
            params: { game1: `double${i + 1}`, game2: `double${j + 1}` },
          });
        }
      }
    }

    return { valid: true, warnings };
  }
}
