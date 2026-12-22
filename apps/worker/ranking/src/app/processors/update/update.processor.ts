import { RankingSystem } from "@badman/backend-database";
import {
  Ranking,
  RankingQueue,
  UpdateRankingJob,
  ProcessJob,
  FailedJobReporter,
} from "@badman/backend-queue";
import { CalculationService } from "@badman/backend-ranking";
import { Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { Job } from "bull";

/** Also the worker's one reporter of failed jobs on this queue (spec 041, FR-032). */
@Processor({
  name: RankingQueue,
})
export class RankingProcessor extends FailedJobReporter {
  private readonly _logger = new Logger(RankingProcessor.name);

  constructor(private calculationService: CalculationService) {
    super();
    this._logger.debug("SyncRanking");
  }

  @ProcessJob(Ranking.UpdateRanking)
  async startSimulation(job: Job<UpdateRankingJob>): Promise<void> {
    this._logger.log("Start update ranking");

    const system = await RankingSystem.findByPk(job.data.systemId);
    if (!system) {
      this._logger.error("System not found");
      throw new Error("System not found");
    }

    await this.calculationService.updateRanking(system.id, { ...job.data });
  }
}
