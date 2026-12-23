import { EncounterCompetition } from "@badman/backend-database";
import { Sync, SyncQueue, ProcessJob } from "@badman/backend-queue";
import { Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import axios from "axios";
import { XMLParser } from "fast-xml-parser";
import { Job } from "bull";
import { formatEncounterDateForApi } from "./change-date-utils";
import { ConfigType } from "@badman/utils";

@Processor({
  name: SyncQueue,
})
export class SyncDateProcessor {
  private readonly logger = new Logger(SyncDateProcessor.name);

  constructor(private configService: ConfigService<ConfigType>) {
    this.logger.debug("SyncDateConsumer");
  }

  @ProcessJob(Sync.ChangeDate)
  async acceptDate(job: Job<{ encounterId: string }>) {
    // dont' run in beta or dev
    // "beta" was renamed to "staging"; consider updating this comment later.
    if (this.configService.get("VR_CHANGE_DATES") !== true) {
      this.logger.log("VR_CHANGE_DATES is not true", this.configService.get("VR_CHANGE_DATES"));
      return;
    }

    const encounter = await EncounterCompetition.findByPk(job.data.encounterId);

    if (!encounter) {
      this.logger.error(`Encounter ${job.data.encounterId} not found`);
      return;
    }

    try {
      // Check if visual reality has same date stored
      const draw = await encounter.getDrawCompetition();
      const subEvent = await draw.getSubEventCompetition();
      const event = await subEvent.getEventCompetition();

      if (event.visualCode === null) {
        this.logger.error(`No visual code found for ${event?.name}`);
        return;
      }

      if (!encounter.visualCode) {
        this.logger.error(`No visual code found for encounter ${encounter.id} — cannot sync date`);
        return;
      }

      const url = `${this.configService.get("VR_API")}/Tournament/${event.visualCode}/Match/${
        encounter.visualCode
      }/Date`;

      const toernooiUrl = `https://www.toernooi.nl/sport/teammatch.aspx?id=${event.visualCode}&match=${encounter.visualCode}`;

      this.logger.log(
        `Changing date for encounter ${job.data.encounterId}. Original date: ${encounter.originalDate}, new date: ${encounter.date}. Toernooi url: ${toernooiUrl}`
      );

      const body = `
    <TournamentMatch>
        <TournamentID>${event.visualCode}</TournamentID>
        <MatchID>${encounter.visualCode}</MatchID>
        <MatchDate>${formatEncounterDateForApi(encounter.date as Date, "Europe/Brussels")}</MatchDate>
    </TournamentMatch>
  `;

      const options = {
        url,
        method: "PUT",
        withCredentials: true,
        auth: {
          username: `${this.configService.get("VR_API_USER")}`,
          password: `${this.configService.get("VR_API_PASS")}`,
        },
        headers: { "Content-Type": "application/xml" },
        data: body,
      };

      if (this.configService.get("NODE_ENV") === "production") {
        const resultPut = await axios(options);
        const parser = new XMLParser();

        // Check if the response is already an object or needs parsing
        let bodyPut;
        if (typeof resultPut.data === "string") {
          // Parse XML string
          bodyPut = parser.parse(resultPut.data).Result;
        } else {
          // Response is already a JavaScript object
          bodyPut = resultPut.data.Result;
        }

        // Check for errors
        if (
          (bodyPut.Error?.Code !== 0 && bodyPut.Error?.Code !== "0") ||
          bodyPut.Error?.Message !== "Success."
        ) {
          this.logger.error(options);
          throw new Error(bodyPut.Error?.Message);
        }

        encounter.dateSyncedAt = new Date();
      } else {
        this.logger.debug(options);
        this.logger.log(
          `[SyncDateProcessor] Skipping VR API call in non-production — dateSyncedAt NOT updated`
        );
      }
    } catch (error) {
      this.logger.error(error);
      encounter.dateSyncedAt = undefined;
    } finally {
      await encounter.save();
    }
  }
}

interface _Result {
  TournamentMatch?: TournamentMatch;
  Error?: XmlError;
  _Version: string;
}

interface TournamentMatch {
  TournamentID: string;
  MatchID: string;
  MatchDate: Date;
}

interface XmlError {
  Code: number;
  Message: string;
}
