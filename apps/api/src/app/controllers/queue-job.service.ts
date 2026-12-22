import { getSyncJobOptions, RankingQueue, SyncQueue } from "@badman/backend-queue";
import { InjectQueue } from "@nestjs/bull";
import { HttpException, Injectable } from "@nestjs/common";
import { Queue } from "bull";

export interface QueueJobRequest {
  job: string;
  queue: typeof SyncQueue | typeof RankingQueue;
  jobArgs: { [key: string]: unknown };
  removeOnComplete: boolean;
  removeOnFail: boolean;
}

/** Adds a job requested over REST to its queue, on behalf of `userId`. */
@Injectable()
export class QueueJobService {
  constructor(
    @InjectQueue(RankingQueue) private _rankingQueue: Queue,
    @InjectQueue(SyncQueue) private _syncQueue: Queue
  ) {}

  async add(userId: string, args: QueueJobRequest) {
    const jobArgs = { ...(args.jobArgs ?? {}), userId };

    switch (args.queue) {
      case SyncQueue:
        return this._syncQueue.add(
          args.job,
          jobArgs,
          getSyncJobOptions({
            removeOnComplete: args.removeOnComplete ?? true,
            removeOnFail: args.removeOnFail ?? 50,
          })
        );
      case RankingQueue:
        return this._rankingQueue.add(args.job, jobArgs, {
          removeOnComplete: args.removeOnComplete ?? true,
          removeOnFail: args.removeOnFail ?? 50,
        });
      default:
        throw new HttpException("Unknown queue", 500);
    }
  }
}
