import { RankingSystem } from "@badman/backend-database";
import { Sync, SyncQueue, TransactionManager, ProcessJob, jobOptions } from "@badman/backend-queue";
import { InjectQueue, Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { Job, Queue } from "bull";

@Processor({
  name: SyncQueue,
})
export class DrawTournamentScheduler {
  private readonly logger = new Logger(DrawTournamentScheduler.name);

  constructor(
    private readonly _transactionManager: TransactionManager,
    @InjectQueue(SyncQueue) private readonly _syncQueue: Queue
  ) {}

  @ProcessJob(Sync.ScheduleSyncTournamentDraw)
  async ScheduleSyncTournamentDraw(
    job: Job<{
      subEventId: string;

      eventCode: string;
      drawId: string;
      drawCode: number;
      rankingSystemId: string;
    }>
  ): Promise<void> {
    const transactionId = await this._transactionManager.transaction();

    if (!job.data.rankingSystemId) {
      job.data.rankingSystemId = (
        await RankingSystem.findOne({
          where: {
            primary: true,
          },
        })
      ).id;
    }

    const executor = await this._syncQueue.add(
      Sync.ProcessSyncTournamentDraw,
      {
        transactionId,
        ...job.data,
      },
      jobOptions(Sync.ProcessSyncTournamentDraw)
    );

    try {
      this._transactionManager.addJob(transactionId, executor);
      await executor.finished();

      // check evey 3 seconds if the job is finished
      while (!(await this._transactionManager.transactionFinished(transactionId))) {
        this.logger.debug(`Waiting for jobs to finish`);
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }

      if (await this._transactionManager.transactionErrored(transactionId)) {
        throw new Error("Error in transaction");
      }

      await this._transactionManager.commitTransaction(transactionId);

      this.logger.debug(`Synced tournament draw`);
    } catch (error) {
      await this._transactionManager.rollbackTransaction(transactionId);
      this.logger.error(`Failed to sync tournament draw`, error);
    }
  }
}
