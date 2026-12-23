import { Game, Player, RankingSystem } from "@badman/backend-database";
import {
  Badminton,
  Simulation,
  SimulationPointsJob,
  ProcessJob,
  FailedJobReporter,
} from "@badman/backend-queue";
import { BelgiumFlandersPointsService } from "@badman/belgium-flanders-points";
import { Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { Job } from "bull";

/** Also the worker's one reporter of failed jobs on this queue (spec 041, FR-032). */
@Processor({
  name: Badminton.Belgium.Flanders.Points,
})
export class PointProcessor extends FailedJobReporter {
  private readonly logger = new Logger(PointProcessor.name);

  constructor(private readonly pointService: BelgiumFlandersPointsService) {
    super();
  }

  @ProcessJob({
    name: Simulation.CalculatePoint,
  })
  async calulatePlace(job: Job<SimulationPointsJob>) {
    const game = await Game.findByPk(job.data.gameId, {
      // A game of a removed event keeps its points (BAD-506), and may be hidden after its job
      // was queued.
      paranoid: false,
      include: [
        {
          model: Player,
          // A deleted player keeps their level in the points of a game (BAD-475).
          paranoid: false,
        },
      ],
    });
    if (!game) {
      this.logger.error(`game not found ${job.data.gameId}`);
      throw new Error("game not found");
    }

    const system = await RankingSystem.findByPk(job.data.systemId);
    if (!system) {
      this.logger.error(`System not found ${job.data.systemId}`);
      throw new Error("System not found");
    }

    await this.pointService.createRankingPointforGame(system, game, {});
  }
}
