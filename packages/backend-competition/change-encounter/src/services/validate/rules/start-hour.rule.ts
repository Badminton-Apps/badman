import { BRUSSELS_TIME_ZONE } from "@badman/utils";
import {
  EncounterValidationData,
  EncounterValidationError,
  EncounterValidationOutput,
} from "../../../models";
import { Rule } from "./_rule.base";

export type StartHourRuleParams = {
  encounterId: string;
  date: Date;
  /** The start time in Brussels, "HH:mm" */
  startTime: string;
  /** "monday" … "sunday" */
  dayOfWeek: string;
  /** The earliest allowed start time that day, "HH:mm" */
  from: string;
  /** The latest allowed start time that day, "HH:mm" */
  to: string;
};

/** Allowed start times, Brussels time, both ends included. */
const WEEKDAY_HOURS = { from: "19:00", to: "21:00" };
const WEEKEND_HOURS = { from: "09:00", to: "21:00" };
const WEEKEND = ["saturday", "sunday"];

const brusselsClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: BRUSSELS_TIME_ZONE,
  weekday: "long",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * Checks the start time of a proposed date: between 19:00 and 21:00 on a
 * weekday (Monday–Friday) and between 09:00 and 21:00 at the weekend, Brussels
 * time, both ends included (C320 art. 70; Badminton Vlaanderen, S5-V6).
 *
 * A warning for now: whether Badman refuses a date outside those hours is
 * still open with Badminton Vlaanderen (S5-V13, S5-V14; BAD-496). Only
 * proposed dates are checked, not the encounter's current date.
 */
export class StartHourRule extends Rule {
  static override readonly description = "all.rules.change-encounter.start-hour";

  async validate(changeEncounter: EncounterValidationData): Promise<EncounterValidationOutput> {
    const errors = [] as EncounterValidationError<StartHourRuleParams>[];
    const warnings = [] as EncounterValidationError<StartHourRuleParams>[];
    const { encounter, suggestedDates } = changeEncounter;

    for (const suggestedDate of suggestedDates ?? []) {
      const date = new Date(suggestedDate.date);
      const { dayOfWeek, startTime } = StartHourRule.brusselsStart(date);
      const hours = WEEKEND.includes(dayOfWeek) ? WEEKEND_HOURS : WEEKDAY_HOURS;

      // "HH:mm" strings compare in time order
      if (startTime < hours.from || startTime > hours.to) {
        warnings.push({
          message: "all.competition.change-encounter.errors.start-hour" as any,
          params: {
            encounterId: encounter.id,
            date: suggestedDate.date,
            startTime,
            dayOfWeek,
            ...hours,
          },
        });
      }
    }

    return { valid: true, errors, warnings };
  }

  /** The day of the week ("tuesday") and start time ("21:30") in Brussels. */
  static brusselsStart(date: Date): { dayOfWeek: string; startTime: string } {
    const parts = brusselsClock.formatToParts(date);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((p) => p.type === type)?.value ?? "";
    return {
      dayOfWeek: part("weekday").toLowerCase(),
      startTime: `${part("hour")}:${part("minute")}`,
    };
  }
}
