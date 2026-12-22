import {
  EventTournament,
  activeFirst,
  logStillDeleted,
  restoreForSync,
} from "@badman/backend-database";
import { addDays, differenceInDays } from "date-fns";
import { StepProcessor, StepOptions } from "../../../../processing";
import { VisualService, XmlTournament } from "@badman/backend-visual";
import { Logger } from "@nestjs/common";
import { Op } from "sequelize";

export interface EventStepData {
  existed: boolean;
  event: EventTournament;
  internalId: number;
}

export class TournamentSyncEventProcessor extends StepProcessor {
  constructor(
    protected readonly visualTournament: XmlTournament,
    protected readonly visualService: VisualService,
    options?: StepOptions
  ) {
    if (!options) {
      options = {};
    }

    options.logger = options.logger || new Logger(TournamentSyncEventProcessor.name);
    super(options);
  }

  public async process(): Promise<EventStepData> {
    this.logger.debug(`Searching for ${this.visualTournament.Name}`);
    // Deleted events too: an event the federation still has is restored, not created again
    // (BAD-475). An active event comes first.
    let [event] = activeFirst(
      await EventTournament.findAll({
        where: {
          [Op.or]: [
            { name: `${this.visualTournament.Name}` },
            { visualCode: `${this.visualTournament.Code}` },
          ],
        },
        paranoid: false,
        transaction: this.transaction,
      })
    );
    logStillDeleted(
      this.logger,
      "EventTournament",
      await restoreForSync("EventTournament", [event], this.transaction)
    );
    let existed = true;

    if (!event) {
      existed = false;
      const dates: Date[] = [];
      let date = new Date(this.visualTournament.StartDate);
      const endDate = new Date(this.visualTournament.EndDate);
      while (differenceInDays(endDate, date) >= 0) {
        dates.push(new Date(date));
        date = addDays(date, 1);
      }

      const visualTournament = await this.visualService.getTournament(this.visualTournament.Code);

      this.logger.debug(`EventTournament ${visualTournament.Name} not found, creating`);
      event = new EventTournament({
        name: visualTournament.Name,
        firstDay: visualTournament.StartDate,
        visualCode: visualTournament.Code,
        dates: dates.map((r) => r.toISOString()).join(","),
        tournamentNumber: visualTournament.Number,
      });
    } else {
      // Later we will change the search function to use the tournament code
      if (event.visualCode === null || event.visualCode !== this.visualTournament.Code) {
        event.visualCode = this.visualTournament.Code;
      }
    }

    event.lastSync = new Date();
    await event.save({ transaction: this.transaction });

    return {
      // stop: existed,
      existed,
      event,
      internalId: parseInt(this.visualTournament.Code, 10),
    };
  }
}
