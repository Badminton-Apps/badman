import { EncounterCompetition, Location, Rule } from "@badman/backend-database";
import { ValidationService } from "@badman/backend-validation";
import { encounterSeason, seasonHalf } from "@badman/utils";
import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Op, Transaction } from "sequelize";
import moment from "moment-timezone";
import {
  EncounterValidationOutput,
  EncounterValidationData,
  EncounterValidationError,
  HallCapacity,
  HallCapacitySlot,
} from "../../models";
import {
  CompetitionWeekRule,
  DatePeriodRule,
  ExceptionRule,
  findHallTimeSlot,
  HolidayRule,
  LocationRule,
  LocationRuleParams,
  SemesterRule,
  slotCapacity,
  StartHourRule,
  TeamClubRule,
} from "./rules";

@Injectable()
export class EncounterValidationService extends ValidationService<
  EncounterValidationData,
  EncounterValidationError<unknown>
> {
  override group = "change-encounter";

  private readonly _logger = new Logger(EncounterValidationService.name);

  override async onApplicationBootstrap() {
    this._logger.log("Initializing rules");
    await this.clearRules();

    await this.registerRule(SemesterRule);
    await this.registerRule(DatePeriodRule);
    await this.registerRule(TeamClubRule);
    await this.registerRule(ExceptionRule);
    await this.registerRule(LocationRule, { activated: true });
    await this.registerRule(StartHourRule);
    await this.registerRule(CompetitionWeekRule);
    await this.registerRule(HolidayRule);

    this._logger.log("Rules initialized");
  }

  override async fetchData(args: {
    teamId: string;
    encounterId?: string;
    suggestedDates?: {
      date: Date;
      locationId: string;
    }[];
  }): Promise<EncounterValidationData> {
    // get encounters for the team
    const encounter = await EncounterCompetition.findByPk(args.encounterId, {
      attributes: ["id", "date", "drawId", "locationId", "homeTeamId", "awayTeamId"],
      order: [["date", "DESC"]],
      include: [
        {
          association: "home",
          attributes: ["id", "name", "clubId"],
          paranoid: false,
        },
        {
          association: "away",
          attributes: ["id", "name", "clubId"],
          paranoid: false,
        },
      ],
    });

    if (!encounter) {
      throw new NotFoundException("Encounter not found");
    }

    const draw = await encounter.getDrawCompetition({
      attributes: ["id", "name", "subeventId"],
      include: [
        {
          association: "subEventCompetition",
          attributes: ["id", "name", "eventId", "eventType"],
          include: [
            {
              association: "eventCompetition",
              attributes: ["id", "name", "type", "infoEvents"],
            },
          ],
        },
      ],
    });

    const encounters = await draw.getEncounterCompetitions({
      attributes: ["id", "date", "drawId", "locationId", "homeTeamId", "awayTeamId"],
      order: [["date", "DESC"]],
      where: {
        // filter only on the teams currently changing
        [Op.or]: [
          {
            homeTeamId: encounter.homeTeamId,
          },
          {
            awayTeamId: encounter.homeTeamId,
          },
          {
            homeTeamId: encounter.awayTeamId,
          },
          {
            awayTeamId: encounter.awayTeamId,
          },
        ],
      },
      include: [
        {
          association: "home",
          attributes: ["id", "clubId"],
          paranoid: false,
        },
        {
          association: "away",
          attributes: ["id", "clubId"],
          paranoid: false,
        },
      ],
    });

    // Filter out undated encounters before computing season; fall back to current season.
    // encounterSeason maps January-June dates in year N+1 to season N (BAD-397).
    const datedEncounters = encounters.filter((r) => r.date != null);
    const season =
      datedEncounters.length > 0
        ? Math.min(...datedEncounters.map((r) => encounterSeason(r.date!)))
        : encounterSeason();
    const encountersSem1 = encounters.filter(
      (r) => r.date && seasonHalf(r.date, season) === "first"
    );
    const encountersSem2 = encounters.filter(
      (r) => r.date && seasonHalf(r.date, season) === "second"
    );

    const indexSem1 = encountersSem1.findIndex((r) => r.id === encounter.id);
    const indexSem2 = encountersSem2.findIndex((r) => r.id === encounter.id);
    const semseter1 = indexSem1 > -1;
    const index = semseter1 ? indexSem1 : indexSem2;

    const locationIds: string[] = [];
    if (encounter.locationId) {
      locationIds.push(encounter.locationId);
    }
    if (args.suggestedDates) {
      locationIds.push(...args.suggestedDates.map((r) => r.locationId).filter(Boolean));
    }

    const locations = await Location.findAll({
      attributes: ["id", "name"],
      where: {
        id: locationIds,
      },
      include: [
        {
          association: "availabilities",
          where: {
            season: season,
          },
        },
      ],
    });

    return {
      draw,
      locations,
      season,
      encountersSem1,
      encountersSem2,
      semseter1,
      index,

      encounter,
      suggestedDates: args.suggestedDates,
    };
  }

  /**
   * The full-hall check for one new date, read straight from the database: no
   * cache, and inside the caller's transaction. The confirm step runs it again
   * after it locked the hall, so two confirmations cannot both take the last
   * free place of a slot (BAD-464). Returns only full-hall errors; the other
   * hall checks ran with `validate`.
   */
  async locationCapacityErrors(
    args: { encounterId: string; date: Date; locationId: string; season: number },
    transaction?: Transaction
  ): Promise<EncounterValidationError<LocationRuleParams>[]> {
    // Switching the hall rule off in the rules table also switches off this check.
    if (!(await this._hallRuleActive(transaction))) {
      return [];
    }

    const locations = await Location.findAll({
      attributes: ["id", "name"],
      where: { id: args.locationId },
      include: [{ association: "availabilities", where: { season: args.season } }],
      transaction,
    });

    const { err } = await new LocationRule().checkifLocationIsFree(
      args.date,
      args.locationId,
      args.encounterId,
      locations,
      true,
      transaction
    );

    return err.filter(
      (e) => e.message === "all.competition.change-encounter.errors.location-not-free"
    );
  }

  /**
   * The free places per time slot of the halls, for every date in the range
   * (BAD-464). Counts the way the full-hall check does: the same slot lookup
   * (closures included), floor(courts / 2) encounters per slot, every
   * encounter at that hall at exactly that date and time. With the hall rule
   * switched off, or for a slot without a number of courts, the capacity is
   * `null`: no limit is checked. Reads the halls and the encounters once for
   * the whole range.
   */
  async hallCapacity(args: {
    locationIds: string[];
    season: number;
    from: Date;
    to: Date;
  }): Promise<HallCapacity[]> {
    const { locationIds, season, from, to } = args;
    if (locationIds.length === 0) {
      return [];
    }

    const checked = await this._hallRuleActive();
    const locations = await Location.findAll({
      attributes: ["id", "name"],
      where: { id: locationIds },
      include: [{ association: "availabilities", where: { season } }],
    });
    const encounters = await EncounterCompetition.findAll({
      attributes: ["id", "date", "locationId"],
      where: { locationId: locationIds, date: { [Op.between]: [from, to] } },
    });

    const planned = new Map<string, number>();
    for (const encounter of encounters) {
      if (!encounter.date || !encounter.locationId) continue;
      const key = `${encounter.locationId}|${new Date(encounter.date).getTime()}`;
      planned.set(key, (planned.get(key) ?? 0) + 1);
    }

    return locations.map((location) => {
      const slots: HallCapacitySlot[] = [];
      for (const date of slotStarts(location, from, to)) {
        const { slot, time } = findHallTimeSlot(date, location);
        if (!slot) continue;
        const capacity = checked ? slotCapacity(slot) : null;
        const count = planned.get(`${location.id}|${date.getTime()}`) ?? 0;
        slots.push({
          date,
          startTime: time,
          endTime: slot.endTime,
          courts: slot.courts,
          capacity,
          planned: count,
          free: capacity === null ? null : Math.max(capacity - count, 0),
        });
      }
      return { locationId: location.id, locationName: location.name, slots };
    });
  }

  /** The hall rule counts unless it is switched off in the rules table. */
  private async _hallRuleActive(transaction?: Transaction) {
    const rule = await Rule.findOne({
      attributes: ["activated"],
      where: { group: this.group, name: LocationRule.name },
      transaction,
    });
    return !rule || rule.activated;
  }

  /**
   * Validate the ChangeEncounter
   *
   * @param changeEncounter ChangeEncounter configuaration
   * @returns Whether the ChangeEncounter is valid or not
   */
  override async validate(
    args: {
      encounterId?: string;
      suggestedDates?: {
        date: Date;
        locationId: string;
      }[];
    },
    runFor?: { playerId?: string; teamId?: string; clubId?: string }
  ) {
    const data = await super.validate(args, runFor);

    return {
      valid: data.valid,
      errors: data.errors,
      warnings: data.warnings,
      validators: data.validators,
    } as EncounterValidationOutput;
  }
}

/**
 * Every start of a time slot the hall's availabilities enter between `from`
 * and `to`, on the Brussels clock, sorted and without duplicates. Which slot
 * applies at each start is left to `findHallTimeSlot`.
 */
function slotStarts(location: Location, from: Date, to: Date): Date[] {
  const starts = new Map<number, Date>();
  const lastDay = moment(to).tz("Europe/Brussels").startOf("day");
  for (
    let day = moment(from).tz("Europe/Brussels").startOf("day");
    !day.isAfter(lastDay);
    day = day.clone().add(1, "day")
  ) {
    const weekday = day.clone().locale("en").format("dddd").toLowerCase();
    for (const availability of location.availabilities ?? []) {
      for (const entry of availability.days ?? []) {
        if (entry.day !== weekday || !entry.startTime) continue;
        const start = moment.tz(
          `${day.format("YYYY-MM-DD")} ${entry.startTime}`,
          "YYYY-MM-DD HH:mm",
          "Europe/Brussels"
        );
        if (!start.isValid() || start.isBefore(from) || start.isAfter(to)) continue;
        starts.set(start.valueOf(), start.toDate());
      }
    }
  }
  return [...starts.keys()].sort((a, b) => a - b).map((key) => starts.get(key)!);
}
