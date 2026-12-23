import { CompetitionHoliday, competitionHolidayOn } from "@badman/utils";
import {
  EncounterValidationData,
  EncounterValidationError,
  EncounterValidationOutput,
} from "../../../models";
import { Rule } from "./_rule.base";

export type HolidayRuleParams = {
  encounterId: string;
  date: Date;
  holiday: CompetitionHoliday;
};

/**
 * Warns when a proposed date is a public holiday (`competitionHolidays`):
 * Badminton Vlaanderen (S5-V8) marks them because most sports halls are
 * closed. Competition is allowed on those days, so the move goes through
 * (S5-V16). Only proposed dates are checked, not the encounter's current date.
 */
export class HolidayRule extends Rule {
  static override readonly description = "all.rules.change-encounter.holiday";

  async validate(changeEncounter: EncounterValidationData): Promise<EncounterValidationOutput> {
    const errors = [] as EncounterValidationError<HolidayRuleParams>[];
    const warnings = [] as EncounterValidationError<HolidayRuleParams>[];
    const { encounter, suggestedDates } = changeEncounter;

    for (const suggestedDate of suggestedDates ?? []) {
      const holiday = competitionHolidayOn(new Date(suggestedDate.date));
      if (holiday) {
        warnings.push({
          message: "all.competition.change-encounter.errors.holiday",
          params: { encounterId: encounter.id, date: suggestedDate.date, holiday },
        });
      }
    }

    return { valid: true, errors, warnings };
  }
}
