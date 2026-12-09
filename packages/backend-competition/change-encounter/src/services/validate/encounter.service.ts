import { EncounterCompetition, Location } from "@badman/backend-database";
import { ValidationService } from "@badman/backend-validation";
import { encounterSeason, seasonHalf } from "@badman/utils";
import { Injectable, Logger } from "@nestjs/common";
import { Op } from "sequelize";
import {
  EncounterValidationOutput,
  EncounterValidationData,
  EncounterValidationError,
} from "../../models";
import { DatePeriodRule, ExceptionRule, LocationRule, SemesterRule, TeamClubRule } from "./rules";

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
        },
        {
          association: "away",
          attributes: ["id", "name", "clubId"],
        },
      ],
    });

    if (!encounter) {
      throw new Error("Encounter not found");
    }

    const draw = await encounter.getDrawCompetition({
      attributes: ["id", "name", "subeventId"],
      include: [
        {
          association: "subEventCompetition",
          attributes: ["id", "name", "eventId"],
          include: [
            {
              association: "eventCompetition",
              attributes: ["id", "name", "infoEvents"],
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
        },
        {
          association: "away",
          attributes: ["id", "clubId"],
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
