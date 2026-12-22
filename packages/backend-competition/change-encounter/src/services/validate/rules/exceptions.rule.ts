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
 * Checks that encounters are not on a day the event blocks for competition.
 *
 * Badminton Vlaanderen (S5-V8) sets two kinds of days on the event: forbidden
 * days (competition not allowed), which a proposed date may not fall on, and
 * discouraged days (competition allowed, such as the VK and BK weekends). A
 * proposed date on a discouraged day gives a warning naming the event and the
 * move goes through (S5-V15, BAD-465).
 */
export class ExceptionRule extends Rule {
  static override readonly description = "all.rules.change-encounter.exceptions";

  async validate(changeEncounter: EncounterValidationData): Promise<EncounterValidationOutput> {
    const errors = [] as EncounterValidationError<ExceptionRuleParams>[];
    const warnings = [] as EncounterValidationError<ExceptionRuleParams>[];
    const valid = true;
    const { suggestedDates, encounter, draw } = changeEncounter;
    const infoEvents = draw?.subEventCompetition?.eventCompetition?.infoEvents ?? [];

    // Without suggested dates the encounter's current date is checked: on a
    // blocked day it is a warning only. With suggested dates only those count,
    // since the encounter is being moved away from its current date (BAD-463).
    // An encounter without a date skips this; its suggested dates are still checked (BAD-466).
    if (!suggestedDates?.length && encounter?.date) {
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

        warnings.push(
          ...this.findEncountersOnDiscouragedDays(suggestedDate.date, encounter.id, infoEvents)
        );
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

  /** The discouraged days (competition allowed) a date falls on. */
  findEncountersOnDiscouragedDays(
    date: Date,
    encounterId: string,
    infoEvents: InfoEvent[]
  ): EncounterValidationError<ExceptionRuleParams>[] {
    return (infoEvents ?? [])
      .filter(
        (infoEvent) =>
          infoEvent.allowCompetition === true &&
          moment(date).isBetween(infoEvent.start, infoEvent.end, "day", "[]")
      )
      .map((infoEvent) => ({
        message: "all.competition.change-encounter.errors.discouraged-day" as const,
        params: {
          encounterId,
          date,
          exceptionName: infoEvent.name,
          exceptionStart: moment(infoEvent.start).format("DD/MM/YYYY"),
          exceptionEnd: moment(infoEvent.end).format("DD/MM/YYYY"),
        },
      }));
  }
}
