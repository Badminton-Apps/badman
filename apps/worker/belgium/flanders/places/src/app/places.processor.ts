import { Player, RankingSystem } from "@badman/backend-database";
import {
  Badminton,
  Simulation,
  SimulationPlaceJob,
  ProcessJob,
  FailedJobReporter,
} from "@badman/backend-queue";
import { BelgiumFlandersPlacesService } from "@badman/belgium-flanders-places";
import { isFederationRankingSystem } from "@badman/utils";
import { Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { Job } from "bull";

@Processor({
  name: Badminton.Belgium.Flanders.Places,
})
/** Also the worker's one reporter of failed jobs on this queue (spec 041, FR-032). */
export class PlacesProcessor extends FailedJobReporter {
  private readonly logger = new Logger(PlacesProcessor.name);

  constructor(private readonly placesService: BelgiumFlandersPlacesService) {
    super();
  }

  @ProcessJob({
    name: Simulation.CalculatePlace,
  })
  async calulatePlace(job: Job<SimulationPlaceJob>) {
    const player = await Player.findByPk(job.data.playerId);
    if (!player) {
      this.logger.error(`Player not found ${job.data.playerId}`);
      throw new Error("Player not found");
    }

    const system = await RankingSystem.findByPk(job.data.systemId);
    if (!system) {
      this.logger.error(`System not found ${job.data.systemId}`);
      throw new Error("System not found");
    }
    // Never calculate into the system the ranking sync fills from the
    // federation's publications (BAD-405, S3-V2).
    if (isFederationRankingSystem(system)) {
      this.logger.warn(
        `Skipping place for ${job.data.playerId}: ${system.name} comes from the federation's publications`
      );
      return;
    }

    await this.placesService.newPlaceForPlayer(
      player,
      system,
      new Date(job.data.stop),
      new Date(job.data.start),
      {
        updateRanking: job.data.updateRanking,
      }
    );
  }
}
