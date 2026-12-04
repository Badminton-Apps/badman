import { Queue } from "bull";
import { Sync } from "./events";
import { getSyncJobOptions } from "./sync-job-options";

export type EnterScoresRequest =
  | { outcome: "queued" }
  | { outcome: "retried"; failedReason: string | undefined }
  | { outcome: "skipped"; reason: string };

export type EnterScoresRequestOutcome = EnterScoresRequest["outcome"];

// Matches the message of EnterScoresErrorCode.RESULT_ALREADY_PRESENT in worker-sync; the worker's
// enter-scores.errors spec fails when the two drift apart.
const RESULT_ALREADY_PRESENT_PREFIX = "[RESULT_ALREADY_PRESENT]";
// Same for EnterScoresErrorCode.GAME_NOT_ENTERED.
const GAME_NOT_ENTERED_PREFIX = "[GAME_NOT_ENTERED]";

export function enterScoresJobId(encounterId: string): string {
  return `enter-scores-${encounterId}`;
}

export function isResultAlreadyPresent(failedReason: string | undefined): boolean {
  return failedReason?.startsWith(RESULT_ALREADY_PRESENT_PREFIX) ?? false;
}

export function isGameNotEntered(failedReason: string | undefined): boolean {
  return failedReason?.startsWith(GAME_NOT_ENTERED_PREFIX) ?? false;
}

export interface EnterScoresRequestOptions {
  /** When the encounter's data (games, players, line-ups) last changed. */
  dataChangedAt?: Date;
}

export async function requestEnterScores(
  queue: Queue,
  encounterId: string,
  options: EnterScoresRequestOptions = {}
): Promise<EnterScoresRequest> {
  const jobId = enterScoresJobId(encounterId);
  const existingJob = await queue.getJob(jobId);

  if (!existingJob) {
    await queue.add(Sync.EnterScores, { encounterId }, getSyncJobOptions({ jobId }));
    return { outcome: "queued" };
  }

  const state = await existingJob.getState();
  if (state !== "failed") {
    return { outcome: "skipped", reason: `EnterScores job is ${state}` };
  }
  if (isResultAlreadyPresent(existingJob.failedReason)) {
    return { outcome: "skipped", reason: "toernooi.nl already has a result" };
  }

  if (isGameNotEntered(existingJob.failedReason)) {
    // The cause is in the encounter's data, so retrying only helps after that data changed.
    const failedAt = existingJob.finishedOn ?? 0;
    const changedAt = options.dataChangedAt?.getTime();
    if (changedAt == null || changedAt <= failedAt) {
      return { outcome: "skipped", reason: "data unchanged since GAME_NOT_ENTERED" };
    }
  }

  // add() is a no-op while a job with the same id exists, so a failed job must be retried.
  await existingJob.retry();
  return { outcome: "retried", failedReason: existingJob.failedReason };
}
