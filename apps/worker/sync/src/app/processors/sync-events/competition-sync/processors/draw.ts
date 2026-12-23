import {
  DrawCompetition,
  EncounterCompetition,
  EventCompetition,
  EventEntry,
  Game,
  SubEventCompetition,
} from "@badman/backend-database";
import { Op } from "sequelize";
import { StepProcessor, StepOptions } from "../../../../processing";
import { VisualService, XmlDrawTypeID, XmlTournament } from "@badman/backend-visual";

import { SubEventStepData } from "./subEvent";
import { DrawType, LevelType, runParallel } from "@badman/utils";
import { Logger } from "@nestjs/common";

export interface DrawStepData {
  draw: DrawCompetition;
  internalId: number;
}

/**
 * Whether `subEvent` is the lowest division of a provincial competition:
 * there is no division below it, so its series have no fallers (C320 art.
 * 31§3; Badminton Vlaanderen, BAD-403, S2-V11). The lowest Liga division does
 * have fallers, to 1e provinciale.
 */
export function isLowestProvincialDivision(
  eventType: LevelType | undefined,
  subEvent: Pick<SubEventCompetition, "eventType" | "level">,
  subEvents: Pick<SubEventCompetition, "eventType" | "level">[]
): boolean {
  if (eventType !== LevelType.PROV || !subEvent.level) return false;
  const levels = subEvents
    .filter((s) => s.eventType === subEvent.eventType && s.level)
    .map((s) => s.level as number);
  return subEvent.level >= Math.max(...levels, 0);
}

export class CompetitionSyncDrawProcessor extends StepProcessor {
  public event?: EventCompetition;
  public subEvents?: SubEventStepData[];
  private _dbDraws: DrawStepData[] = [];

  constructor(
    protected readonly visualTournament: XmlTournament,
    protected readonly visualService: VisualService,
    options?: StepOptions
  ) {
    if (!options) {
      options = {};
    }

    options.logger = options.logger || new Logger(CompetitionSyncDrawProcessor.name);
    super(options);
  }

  public async process(): Promise<DrawStepData[]> {
    await runParallel(this.subEvents?.map((e) => () => this._processDraws(e)) ?? []);
    return this._dbDraws;
  }

  private async _processDraws({
    subEvent,
    internalId,
  }: {
    subEvent: SubEventCompetition;
    internalId: number;
  }) {
    const draws = await subEvent.getDrawCompetitions({
      transaction: this.transaction,
    });
    const visualDraws = await this.visualService.getDraws(this.visualTournament.Code, internalId);
    for (const xmlDraw of visualDraws) {
      if (!xmlDraw) {
        continue;
      }
      const dbDraws = draws.filter((r) => r.visualCode === `${xmlDraw.Code}`);
      let dbDraw = null;

      if (dbDraws.length === 1) {
        dbDraw = dbDraws[0];
      } else if (dbDraws.length > 1) {
        this.logger.warn("Having multiple? Removing old");

        // We have multiple encounters with the same visual code
        const [first, ...rest] = dbDraws;
        dbDraw = first;

        // Clean up EventEntries for the draws being removed
        const eventEntries = await EventEntry.findAll({
          where: {
            drawId: {
              [Op.in]: rest.map((e) => e.id),
            },
            entryType: "competition",
          },
          transaction: this.transaction,
        });

        for (const entry of eventEntries) {
          await entry.destroy({ transaction: this.transaction });
        }

        await DrawCompetition.destroy({
          where: {
            id: {
              [Op.in]: rest.map((e) => e.id),
            },
          },
          transaction: this.transaction,
        });
      }

      if (!dbDraw) {
        dbDraw = new DrawCompetition({
          visualCode: `${xmlDraw.Code}`,
          subeventId: subEvent.id,
          type: getDrawType(xmlDraw.TypeID),
        });
        // A new draw gets the default numbers of risers and fallers (one
        // each); the commission adjusts them per series (S2-V11).
        if (
          isLowestProvincialDivision(
            this.event?.type,
            subEvent,
            this.subEvents?.map((s) => s.subEvent) ?? []
          )
        ) {
          dbDraw.fallers = 0;
        }

        function getDrawType(typeID: XmlDrawTypeID): DrawType {
          switch (typeID) {
            case XmlDrawTypeID.Elimination:
              return DrawType.KO;
            case XmlDrawTypeID.RoundRobin:
            case XmlDrawTypeID.FullRoundRobin:
              return DrawType.POULE;
            default:
              return DrawType.QUALIFICATION;
          }
        }
      }
      // update the draw
      dbDraw.size = xmlDraw.Size;
      dbDraw.name = xmlDraw.Name;

      await dbDraw.save({ transaction: this.transaction });

      this._dbDraws.push({
        draw: dbDraw,
        internalId: parseInt(xmlDraw.Code, 10),
      });
    }

    // Remove draw that have no visual code
    const removedDraws = draws.filter((i) => i.visualCode === null);
    for (const removed of removedDraws) {
      // Clean up EventEntries first
      const eventEntries = await EventEntry.findAll({
        where: {
          drawId: removed.id,
          entryType: "competition",
        },
        transaction: this.transaction,
      });

      for (const entry of eventEntries) {
        await entry.destroy({ transaction: this.transaction });
      }

      const gameIds = (
        await Game.findAll({
          attributes: ["id"],
          include: [
            {
              attributes: [],
              model: EncounterCompetition,
              required: true,
              where: {
                drawId: removed.id,
              },
            },
          ],
          transaction: this.transaction,
        })
      )
        ?.map((g) => g.id)
        ?.filter((g) => !!g);

      if (gameIds && gameIds.length > 0) {
        await Game.destroy({
          where: {
            id: {
              [Op.in]: gameIds,
            },
          },
          transaction: this.transaction,
        });
      }
      await removed.destroy({ transaction: this.transaction });
    }
  }
}
