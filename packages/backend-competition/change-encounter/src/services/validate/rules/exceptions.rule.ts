import { InfoEvent } from "@badman/backend-database";
import moment from "moment";
import {
  EncounterValidationData,
  EncounterValidationError,
  EncounterValidationOutput,
} from "../../../models";
import { Rule } from "./_rule.base";

export type ExceptionRuleParams = {
  encounterId: string;
  date?: Date;
  exceptionName?: string;
  exceptionStart?: string;
  exceptionEnd?: string;
  teamName?: string;
};

/**
 * Checks if encounters against the same team are in a different semester
 */
export class ExceptionRule extends Rule {
  static override readonly description = "all.rules.change-encounter.exceptions";

  async validate(changeEncounter: EncounterValidationData): Promise<EncounterValidationOutput> {
    const errors = [] as EncounterValidationError<ExceptionRuleParams>[];
    const warnings = [] as EncounterValidationError<ExceptionRuleParams>[];
    const valid = true;
    const { suggestedDates, encounter, draw } = changeEncounter;
    const infoEvents = draw?.subEventCompetition?.eventCompetition?.infoEvents ?? [];

    // Current encounter date on a blocked day → warning only (the encounter is being moved away from it).
    // An encounter without a date skips this; its suggested dates are still checked (BAD-466).
    if (encounter?.date) {
      const currentDateIssues = this.findEncountersOnExceptionDays(
        encounter.date,
        encounter.id,
        infoEvents
      );
      if (currentDateIssues.length) {
        warnings.push(...currentDateIssues);
      }
    }

    // Proposed dates on a blocked day → error (prevents scheduling to a blocked day)
    if (suggestedDates && encounter) {
      for (const suggestedDate of suggestedDates) {
        const proposedDateIssues = this.findEncountersOnExceptionDays(
          suggestedDate.date,
          encounter.id,
          infoEvents
        );

        if (proposedDateIssues.length) {
          errors.push(...proposedDateIssues);
        }
      }
    }

    return {
      valid,
      errors,
      warnings,
    };
  }

  findEncountersOnExceptionDays(encounteDate: Date, encounterId: string, infoEvents: InfoEvent[]) {
    const warms: EncounterValidationError<ExceptionRuleParams>[] = [];

    if (!infoEvents) {
      return warms;
    }

    for (const infoEvent of infoEvents) {
      if (!(infoEvent.allowCompetition ?? false)) {
        if (moment(encounteDate).isBetween(infoEvent.start, infoEvent.end, "day", "[]")) {
          warms.push({
            message: "all.competition.change-encounter.errors.exception-day",
            params: {
              encounterId: encounterId,
              date: encounteDate,
              exceptionName: infoEvent.name,
              exceptionStart: moment(infoEvent.start).format("DD/MM/YYYY"),
              exceptionEnd: moment(infoEvent.end).format("DD/MM/YYYY"),
            },
          });
        }
      }
    }

    return warms.flat();
  }
}
