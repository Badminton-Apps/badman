import { jobOptions, RankingQueue, SyncQueue } from "@badman/backend-queue";
import { InjectQueue } from "@nestjs/bull";
import { BadRequestException, Injectable } from "@nestjs/common";
import { Queue } from "bull";

export interface QueueJobRequest {
  job: string;
  queue: typeof SyncQueue | typeof RankingQueue;
  jobArgs: { [key: string]: unknown };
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

    // Retry and retention come from the job's policy, not the caller: a retention count would
    // trim every finished job of the queue (spec 041, FR-031).
    switch (args.queue) {
      case SyncQueue:
        return await this._syncQueue.add(args.job, jobArgs, jobOptions(args.job));
      case RankingQueue:
        return await this._rankingQueue.add(args.job, jobArgs, jobOptions(args.job));
      default:
        throw new BadRequestException("Unknown queue");
    }
  }
}
