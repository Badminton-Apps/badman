import { SyncQueue, Sync, ProcessJob } from "@badman/backend-queue";
import { VisualService } from "@badman/backend-visual";
import { InjectQueue, Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { Job, Queue } from "bull";
import { Sequelize } from "sequelize-typescript";
import { RankingSyncArgs, RankingSyncer } from "./ranking-sync";
import { CronJob } from "@badman/backend-database";
import { startLockRenewal } from "../../utils";

@Processor({
  name: SyncQueue,
})
export class SyncRankingProcessor {
  private readonly logger = new Logger(SyncRankingProcessor.name);

  private _rankingSync: RankingSyncer;

  constructor(
    private _sequelize: Sequelize,
    visualService: VisualService,
    @InjectQueue(SyncQueue) readonly rankingQ: Queue
  ) {
    this._rankingSync = new RankingSyncer(visualService, rankingQ, _sequelize);
  }

  @ProcessJob({
    name: Sync.SyncRanking,
  })
  async syncRanking(
    job: Job<{
      start?: string;
      stop?: string;
      traceMemberIds?: string[];
    }>
  ): Promise<void> {
    this.logger.debug(`Syncing Ranking, data: ${JSON.stringify(job.data)}`);

    const transaction = await this._sequelize.transaction();

    const cronJob = await CronJob.findOne({
      where: {
        "meta.jobName": Sync.SyncRanking,
        "meta.queueName": SyncQueue,
      },
    });

    if (!cronJob) {
      throw new Error("Job not found");
    }

    if (cronJob.running) {
      this.logger.log("Job already running");
      return;
    }

    cronJob.amount++;
    await cronJob.save();

    const stopLockRenewal = startLockRenewal(job);
    try {
      // Convert string dates to Date objects
      const processArgs: RankingSyncArgs = {
        transaction,
        traceMemberIds: job.data.traceMemberIds,
      };

      if (job.data.start) {
        processArgs.start = new Date(job.data.start);
      }

      if (job.data.stop) {
        processArgs.stop = new Date(job.data.stop);
      }

      await this._rankingSync.process(processArgs);

      this.logger.debug("Commiting");

      await transaction.commit();
      this.logger.debug("Syncing Ranking done");
    } catch (error) {
      this.logger.error("Rolling back");
      await transaction.rollback();
      throw error;
    } finally {
      stopLockRenewal();
      cronJob.amount--;
      cronJob.lastRun = new Date();
      await cronJob.save();
    }
  }
}
