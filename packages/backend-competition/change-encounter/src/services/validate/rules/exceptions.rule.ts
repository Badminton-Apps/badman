import { InfoEvent } from "@badman/backend-database";
import moment from "moment";
import {
  EncounterValidationData,
  EncounterValidationError,
  EncounterValidationOutput,
} from "../../../models";
import { Rule } from "./_rule.base";

const EXCEPTION_DAY = "all.competition.change-encounter.errors.exception-day" as const;
const DISCOURAGED_DAY = "all.competition.change-encounter.errors.discouraged-day" as const;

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
    // forbidden day it is a warning only. With suggested dates only those count,
    // since the encounter is being moved away from its current date (BAD-463).
    // An encounter without a date skips this; its suggested dates are still checked (BAD-466).
    const currentDate = encounter?.date;
    if (!suggestedDates?.length && currentDate) {
      const { forbidden } = this.infoEventsOn(currentDate, infoEvents);
      warnings.push(
        ...forbidden.map((e) => this.issue(EXCEPTION_DAY, currentDate, encounter.id, e))
      );
    }

    // A proposed date on a forbidden day is refused; on a discouraged day it
    // gives a warning and the move goes through (S5-V15).
    if (suggestedDates && encounter) {
      for (const { date } of suggestedDates) {
        const { forbidden, discouraged } = this.infoEventsOn(date, infoEvents);
        errors.push(...forbidden.map((e) => this.issue(EXCEPTION_DAY, date, encounter.id, e)));
        warnings.push(
          ...discouraged.map((e) => this.issue(DISCOURAGED_DAY, date, encounter.id, e))
        );
      }
    }

    return {
      valid,
      errors,
      warnings,
    };
  }

  /**
   * The info events whose days (both ends included) cover `date`, split into
   * forbidden days (competition not allowed; an unset flag counts as not
   * allowed) and discouraged days (competition allowed).
   */
  infoEventsOn(
    date: Date,
    infoEvents: InfoEvent[] | null | undefined
  ): { forbidden: InfoEvent[]; discouraged: InfoEvent[] } {
    const onDate = (infoEvents ?? []).filter((infoEvent) =>
      moment(date).isBetween(infoEvent.start, infoEvent.end, "day", "[]")
    );
    return {
      forbidden: onDate.filter((infoEvent) => !(infoEvent.allowCompetition ?? false)),
      discouraged: onDate.filter((infoEvent) => infoEvent.allowCompetition ?? false),
    };
  }

  private issue(
    message: typeof EXCEPTION_DAY | typeof DISCOURAGED_DAY,
    date: Date,
    encounterId: string,
    infoEvent: InfoEvent
  ): EncounterValidationError<ExceptionRuleParams> {
    return {
      message,
      params: {
        encounterId,
        date,
        exceptionName: infoEvent.name,
        exceptionStart: moment(infoEvent.start).format("DD/MM/YYYY"),
        exceptionEnd: moment(infoEvent.end).format("DD/MM/YYYY"),
      },
    };
  }
}
