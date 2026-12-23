import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyOutput, AssemblyValidationData, AssemblyValidationError } from "../../../models";
import { Rule } from "./_rule.base";
import { PlayerGenderRuleIndividualParams } from "./player-gender.rule";

/** At most 4 substitutes (C320 art. 53§6). */
export const MAX_SUBSTITUTES = 4;
/** In a mixed team at most 2 men and 2 women (C320 art. 53§6). */
export const MAX_SUBSTITUTES_PER_GENDER_MIXED = 2;

export type TeamSubstitutesMaxParams = { max: number; count: number };
export type TeamSubstitutesGenderMaxParams = { gender: "M" | "F"; max: number; count: number };

/**
 * Checks the number and gender of the substitutes (C320 art. 53§6): at most
 * 4, a men's team 4 men, a women's team 4 women, a mixed team 2 men and 2
 * women. Badminton Vlaanderen (BAD-454, S4-V8).
 */
export class TeamSubstitutesRule extends Rule {
  static override readonly description = "all.rules.team-assembly.team-substitutes";

  async validate(assembly: AssemblyValidationData): Promise<AssemblyOutput> {
    const substitutes = [
      ...new Map(
        (assembly.subtitudes ?? []).filter((p): p is Player => !!p).map((p) => [p.id, p])
      ).values(),
    ];

    const errors = [] as AssemblyValidationError<unknown>[];

    if (substitutes.length > MAX_SUBSTITUTES) {
      errors.push({
        message: "all.competition.team-assembly.errors.substitutes-max",
        params: { max: MAX_SUBSTITUTES, count: substitutes.length } as TeamSubstitutesMaxParams,
      });
    }

    if (assembly.type === SubEventTypeEnum.MX) {
      for (const gender of ["M", "F"] as const) {
        const count = substitutes.filter((p) => p.gender === gender).length;
        if (count > MAX_SUBSTITUTES_PER_GENDER_MIXED) {
          errors.push({
            message: "all.competition.team-assembly.errors.substitutes-gender-max",
            params: {
              gender,
              max: MAX_SUBSTITUTES_PER_GENDER_MIXED,
              count,
            } as TeamSubstitutesGenderMaxParams,
          });
        }
      }
    } else if (assembly.type === SubEventTypeEnum.M || assembly.type === SubEventTypeEnum.F) {
      const gender = assembly.type === SubEventTypeEnum.M ? "M" : "F";
      for (const p of substitutes.filter((p) => p.gender !== gender)) {
        errors.push({
          message: "all.competition.team-assembly.errors.player-gender",
          params: {
            player: { id: p.id, fullName: p.fullName, gender: p.gender },
            gender,
          } as PlayerGenderRuleIndividualParams,
        });
      }
    }

    return { valid: errors.length === 0, errors };
  }
}
