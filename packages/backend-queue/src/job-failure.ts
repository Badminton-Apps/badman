import { jobRequestId, RequestContext } from "@badman/backend-logging";
import { OnQueueFailed } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import { Job } from "bull";

/** Keys that name an id or a code (`id`, `encounterId`, `playerIds`, `eventCode`). */
const ID_KEY = /^(id|.+Id|.+Ids|.+Code)$/;

const isIdValue = (value: unknown): value is string | number =>
  typeof value === "string" || typeof value === "number";

/**
 * The ids in a job's data: top-level keys that name an id or a code, with a string, number or
 * array of those as value. Names, emails, nested models and options are left out, so the result
 * can go to logs, Sentry and the admin queue view (spec 041, FR-037).
 */
export function jobDataIds(data: unknown): Record<string, unknown> | undefined {
  if (data == null || typeof data !== "object" || Array.isArray(data)) {
    return undefined;
  }
  const ids: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!ID_KEY.test(key)) continue;
    if (isIdValue(value) || (Array.isArray(value) && value.every(isIdValue))) {
      ids[key] = value;
    }
  }
  return ids;
}

/**
 * Whether Bull gave up on the job. It sets `finishedOn` only when it moves a job to the failed
 * set: after the last attempt, and also for a discarded job or one that stalled more often than
 * allowed, whatever attempts are left. A retried attempt leaves it unset.
 */
export function isFinalAttempt(job: Pick<Job, "finishedOn">): boolean {
  return job.finishedOn != null;
}

/** A stable key for Sentry grouping, so different errors become different issues. */
export function getErrorIdentifier(err: Error | undefined): string {
  if (err == null) return "unknown";
  const withCode = err as Error & { code?: unknown };
  if (typeof withCode.code === "string") return `${err.name}:${withCode.code}`;
  if (err.name && err.name !== "Error") return err.name;
  return "Error";
}

/**
 * Logs a failed job under its request id, and reports it to Sentry once Bull will not retry it
 * (spec 041, FR-032). An attempt that will be retried is only a warning: the retry may succeed,
 * and if it does not, the last attempt is reported. Sentry gets the job's ids, never its data.
 */
export function reportJobFailure(logger: Logger, job: Job | null, err: Error | undefined): void {
  const requestId = jobRequestId(job ?? undefined);
  RequestContext.run(requestId, () => {
    const queue = job?.queue?.name ?? "unknown";
    const jobName = job?.name ?? "unknown";
    const jobId = job?.id ?? "unknown";
    const attemptsMade = job?.attemptsMade ?? 0;
    const attemptsTotal = job?.opts?.attempts ?? 1;
    const errorMessage =
      err instanceof Error ? err.message : err != null ? String(err) : "unknown error";
    const summary =
      `Job ${jobId} (${jobName}) failed [attempt ${attemptsMade}/${attemptsTotal}]` +
      ` — ids: ${JSON.stringify(jobDataIds(job?.data) ?? {})} — error: ${errorMessage}`;

    // A stalled job that Bull could no longer load arrives as null: report it.
    if (job && !isFinalAttempt(job)) {
      logger.warn(`${summary} — will retry`);
      return;
    }

    logger.error(summary, err instanceof Error ? err.stack : undefined);

    const errorIdentifier = getErrorIdentifier(err);
    Sentry.withScope((scope) => {
      scope.setFingerprint([`${queue}-job-failed`, jobName, errorIdentifier]);
      scope.setTag("queue", queue);
      scope.setTag("job_name", jobName);
      scope.setTag("error_identifier", errorIdentifier);
      scope.setTag("request_id", requestId);
      scope.setContext("bullJob", {
        jobId: `${jobId}`,
        jobName,
        attemptsMade: String(attemptsMade),
        attemptsTotal: String(attemptsTotal),
      });
      if (err instanceof Error) {
        Sentry.captureException(err);
      } else {
        Sentry.captureMessage(`Job ${jobId} (${jobName}) failed: ${errorMessage}`, "error");
      }
    });
  });
}

/**
 * Base class for the one processor per queue and worker that reports failed jobs (spec 041,
 * FR-032). `@OnQueueFailed` listens to the worker's own queue, so each failure is reported once,
 * by the worker that ran the job. Extend it from exactly one `@Processor` class per queue in a
 * worker: every class that extends it adds a listener of its own.
 */
export abstract class FailedJobReporter {
  private readonly failedJobLogger = new Logger(this.constructor.name);

  @OnQueueFailed()
  onJobFailed(job: Job | null, err: Error | undefined): void {
    reportJobFailure(this.failedJobLogger, job, err);
  }
}
