import { Sync, SyncQueue, TransactionManager, ProcessJob, jobOptions } from "@badman/backend-queue";
import { InjectQueue, Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { Job, Queue } from "bull";

@Processor({
  name: SyncQueue,
})
export class MatchTournamentScheduler {
  private readonly logger = new Logger(MatchTournamentScheduler.name);

  constructor(
    private readonly _transactionManager: TransactionManager,
    @InjectQueue(SyncQueue) private readonly _syncQueue: Queue
  ) {}

  @ProcessJob(Sync.ScheduleSyncTournamentGame)
  async ScheduleSyncTournamentGame(
    job: Job<{
      transactionId: string;
      subEventId: string;
      eventCode: string;
      rankingSystemId: string;
      drawId: string;
      gameId: string;
      gameCode: number;
    }>
  ): Promise<void> {
    const transactionId = await this._transactionManager.transaction();

    const executor = await this._syncQueue.add(
      Sync.ProcessSyncTournamentGame,
      {
        transactionId,
        ...job.data,
      },
      jobOptions(Sync.ProcessSyncTournamentGame)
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

      this.logger.debug(`Synced tournament game`);
    } catch (error) {
      await this._transactionManager.rollbackTransaction(transactionId);
      this.logger.error(`Failed to sync tournament game`, error);
    }
  }
}
