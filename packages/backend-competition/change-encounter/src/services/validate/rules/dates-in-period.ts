import { Logger } from "@nestjs/common";
import {
  EncounterValidationOutput,
  EncounterValidationData,
  EncounterValidationError,
} from "../../../models";
import { Rule } from "./_rule.base";
import {
  CalendarRange,
  competitionSeasonWindow,
  encounterSeason,
  isInCompetitionSeason,
  toCalendarDate,
} from "@badman/utils";
import { format, getYear, isSameDay, parseISO } from "date-fns";

export type DatePeriodRuleParams = {
  encounterId: string;
  date?: Date;
  season?: number;
  periodStart?: string;
  periodEnd?: string;
  teamName?: string;
};

/**
 * Checks if all encounters are in the correct period
 */
export class DatePeriodRule extends Rule {
  static override readonly description = "all.rules.change-encounter.date-period";
  private readonly logger = new Logger(DatePeriodRule.name);

  async validate(changeEncounter: EncounterValidationData): Promise<EncounterValidationOutput> {
    const errors = [] as EncounterValidationError<DatePeriodRuleParams>[];
    const warnings = [] as EncounterValidationError<DatePeriodRuleParams>[];
    const valid = true;
    const { suggestedDates, encounter, season } = changeEncounter;
    const effectiveSeason = season || encounterSeason();
    const period = competitionSeasonWindow(effectiveSeason);

    // Without suggested dates the encounter's current date is checked. With
    // suggested dates only those count: the encounter is being moved away from
    // its current date, which may be outside the period (a May encounter).
    if (!suggestedDates?.length) {
      const err = this.isBetween(encounter.date, effectiveSeason, period, encounter.id);
      if (err) {
        errors.push(err);
      }
    }

    if (suggestedDates?.length && encounter) {
      const today = toCalendarDate(new Date());

      for (const suggestedDate of suggestedDates) {
        // A date in the past can never be played: an error, not a warning (BAD-466).
        // Compared on the Brussels calendar date, so a time earlier today still counts.
        if (toCalendarDate(new Date(suggestedDate.date)) < today) {
          errors.push({
            message: "all.competition.change-encounter.errors.past-date" as any,
            params: {
              encounterId: encounter.id,
              date: suggestedDate.date,
              currentDate: new Date(),
            },
          } as EncounterValidationError<DatePeriodRuleParams>);
          continue;
        }

        // Same day as the current date, or outside the period: a warning
        if (encounter.date && isSameDay(suggestedDate.date, encounter.date)) {
          warnings.push({
            message: "all.competition.change-encounter.errors.same-date" as any,
            params: {
              encounterId: encounter.id,
              date: suggestedDate.date,
              currentDate: encounter.date,
            },
          } as EncounterValidationError<DatePeriodRuleParams>);
          continue;
        }

        const warn = this.isBetween(suggestedDate.date, effectiveSeason, period, encounter.id);
        if (warn) {
          warnings.push(warn);
        }
      }
    }

    return {
      valid,
      errors,
      warnings,
    };
  }

  private isBetween(
    inputDate: Date | undefined,
    season: number,
    period: CalendarRange,
    encounterId?: string
  ): EncounterValidationError<DatePeriodRuleParams> | null {
    if (!inputDate) {
      this.logger.warn("No date provided");
      return null;
    }

    if (!encounterId) {
      this.logger.warn("No encounterId provided");
      return null;
    }

    if (!isInCompetitionSeason(inputDate, season)) {
      return {
        message: "all.competition.change-encounter.errors.date-out-of-period",
        params: {
          encounterId,
          date: new Date(inputDate),
          season: getYear(inputDate),
          periodStart: format(parseISO(period.from), "dd/MM/yyyy"),
          periodEnd: format(parseISO(period.to), "dd/MM/yyyy"),
        },
      };
    }

    return null;
  }
}
