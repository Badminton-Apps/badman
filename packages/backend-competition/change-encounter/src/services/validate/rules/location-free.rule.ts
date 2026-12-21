import { AvailabilityDay, EncounterCompetition, Location } from "@badman/backend-database";
import { Logger } from "@nestjs/common";
import moment from "moment-timezone";
import { Op, Transaction } from "sequelize";
import {
  EncounterValidationOutput,
  EncounterValidationData,
  EncounterValidationError,
} from "../../../models";
import { Rule } from "./_rule.base";

export type LocationRuleParams = {
  encounterId: string;
  date?: Date;
  locationName?: string;
  availableCourts?: number;
  requiredCourts?: number;
  conflictingEncounters?: number;
  timeSlot?: string;
  dayOfWeek?: string;
};

/**
 * Checks that the hall has a time slot for the date and room for the encounter.
 *
 * C320: an encounter needs 2 courts, so a slot holds floor(courts / 2)
 * encounters. Counted per time slot the club entered (an availability day's
 * start time with its courts): the encounters at that hall at exactly that
 * date and time, plus the encounter itself.
 *
 * - A proposed date in a full slot is an error: a move may never put more
 *   encounters in a slot than it can hold (BAD-464, S5-V5). Only encounters
 *   whose date is set count; pending proposals do not reserve a slot.
 * - The encounter's current slot being full is a warning: it is already there,
 *   and this path is used to show the state of existing encounters.
 */
export class LocationRule extends Rule {
  static override readonly description = "all.rules.change-encounter.location";
  private readonly logger = new Logger(LocationRule.name);

  async validate(changeEncounter: EncounterValidationData): Promise<EncounterValidationOutput> {
    const errors = [] as EncounterValidationError<LocationRuleParams>[];
    const warnings = [] as EncounterValidationError<LocationRuleParams>[];
    const valid = true;
    const { encounter, suggestedDates, locations } = changeEncounter;

    if (!encounter) {
      return { valid, errors, warnings };
    }

    if (!suggestedDates || suggestedDates.length === 0) {
      // No date change proposed: validate the current slot.
      if (encounter.date && encounter.locationId) {
        const { err, warn } = await this.checkifLocationIsFree(
          encounter.date,
          encounter.locationId,
          encounter.id,
          locations
        );
        errors.push(...err);
        warnings.push(...warn);
      }
    } else {
      // A date change is proposed: the encounter is moving away from the current
      // slot, so its capacity is irrelevant. Only validate the proposed dates.
      for (const suggestedDate of suggestedDates) {
        const unchanged =
          !!encounter.date &&
          moment(suggestedDate.date).isSame(encounter.date, "minute") &&
          suggestedDate.locationId === encounter.locationId;
        if (unchanged) {
          continue;
        }

        const suggestedLocation = locations.find((l) => l.id === suggestedDate.locationId);
        if (!suggestedLocation) {
          warnings.push({
            message: "all.competition.change-encounter.errors.location-not-found" as any,
            params: {
              encounterId: encounter.id,
              date: suggestedDate.date,
              locationName: "Unknown location",
            },
          });
          continue;
        }

        const { err, warn } = await this.checkifLocationIsFree(
          suggestedDate.date,
          suggestedDate.locationId,
          encounter.id,
          locations,
          true
        );
        errors.push(...err);
        warnings.push(...warn);
      }
    }

    return {
      valid,
      errors,
      warnings,
    };
  }

  /**
   * @param isSuggested a proposed date: a full slot is an error instead of a warning
   * @param transaction counts inside it, so the confirm step sees the moves
   *   committed before it took the hall lock
   */
  async checkifLocationIsFree(
    encounterDate: Date,
    locationId: string,
    encounterId: string,
    locations: Location[],
    isSuggested = false,
    transaction?: Transaction
  ) {
    const err: EncounterValidationError<LocationRuleParams>[] = [];
    const warn: EncounterValidationError<LocationRuleParams>[] = [];

    if (!locations || !locationId) {
      return { err, warn };
    }

    const otherEncounters = await EncounterCompetition.findAll({
      attributes: ["id"],
      where: {
        locationId: locationId,
        date: encounterDate,
        id: { [Op.ne]: encounterId },
      },
      transaction,
    });

    // The other encounters in the slot plus this one, which sits there or moves
    // there. It is never counted twice.
    const count = otherEncounters.length + 1;

    const location = locations.find((r) => r.id === locationId);

    let slot: AvailabilityDay | null = null;
    let tzDay = "";
    let tzTime = "";

    for (const availability of location?.availabilities ?? []) {
      const tzDate = moment(encounterDate).tz("Europe/Brussels").locale("en");
      tzDay = tzDate.format("dddd").toLowerCase();
      tzTime = tzDate.format("HH:mm");

      const filteredDays = availability.days?.filter((r) => r.day === tzDay);
      const filteredSlots = filteredDays?.find((r) => r.startTime === tzTime);

      let isOnExceptionDay = false;
      for (const exception of availability.exceptions ?? []) {
        if (moment(encounterDate).isBetween(exception.start, exception.end, "day", "[]")) {
          isOnExceptionDay = true;
        }
      }

      if (filteredSlots != null && !slot && !isOnExceptionDay) {
        slot = filteredSlots;
      }
    }

    if (slot) {
      // A slot without a number of courts (older hall data) cannot be counted:
      // no capacity check rather than refusing every move to it.
      const capacity = slot.courts ? Math.floor(slot.courts / 2) : null;
      if (capacity !== null && count > capacity) {
        (isSuggested ? err : warn).push({
          message: "all.competition.change-encounter.errors.location-not-free",
          params: {
            encounterId: encounterId,
            date: encounterDate,
            locationName: location?.name,
            availableCourts: slot?.courts ?? 0,
            requiredCourts: count * 2,
            conflictingEncounters: count,
            timeSlot: `${tzDay} ${tzTime}`,
            dayOfWeek: tzDay,
          },
        });
      }
    } else {
      err.push({
        message: "all.competition.change-encounter.errors.location-no-timeslot",
        params: {
          encounterId: encounterId,
          date: encounterDate,
          locationName: location?.name,
          dayOfWeek: tzDay,
          timeSlot: tzTime,
        },
      });
    }

    return {
      err,
      warn,
    };
  }
}
