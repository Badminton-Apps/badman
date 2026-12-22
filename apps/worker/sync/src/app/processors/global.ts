import { FailedJobReporter, SyncQueue } from "@badman/backend-queue";
import { InjectQueue, OnGlobalQueueError, Processor } from "@nestjs/bull";
import * as Sentry from "@sentry/nestjs";
import { Logger, OnModuleInit } from "@nestjs/common";
import { Job, Queue } from "bull";

/**
 * The sync worker's one reporter of failed jobs: `FailedJobReporter` logs every failed attempt and
 * reports the last one to Sentry (spec 041, FR-032). No other sync processor may extend it, or a
 * failure would be reported once per class.
 */
@Processor({
  name: SyncQueue,
})
export class GlobalConsumer extends FailedJobReporter implements OnModuleInit {
  private readonly logger = new Logger(GlobalConsumer.name);

  constructor(@InjectQueue(SyncQueue) private readonly queue: Queue) {
    super();
  }

  onModuleInit() {
    this.queue.on("stalled", (job: Job) => {
      this.logger.warn(`Job ${job.id} (${job.name}) stalled`);
    });
  }

  @OnGlobalQueueError()
  onGlobalError(err: Error | undefined) {
    const message =
      err instanceof Error ? err.message : err != null ? String(err) : "unknown error";
    const stack = err instanceof Error ? err.stack : undefined;
    this.logger.error(`Queue error: ${message}`, stack);
    Sentry.withScope((scope) => {
      scope.setTag("queue", SyncQueue);
      if (err) {
        Sentry.captureException(err);
      } else {
        Sentry.captureMessage(`Queue error: ${message}`, "error");
      }
    });
  }
}
