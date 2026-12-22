import { JobOptions } from "bull";
import { Ranking, Simulation, Sync } from "./events";

const DAY_SECONDS = 24 * 60 * 60;

/**
 * How long Bull keeps finished jobs (spec 041, FR-031, research R13). By age only: when a job
 * finishes, Bull trims the queue's whole completed or failed set, not just that job's own entry.
 * A count would evict jobs that `TransactionManager` and `job.finished()` callers still wait on
 * (an evicted job reads as neither completed nor failed, so they would wait forever), and a
 * failed EnterScores job that `requestEnterScores` looks up by id.
 */
export const KEEP_COMPLETED_JOBS = Object.freeze({ age: 7 * DAY_SECONDS });
export const KEEP_FAILED_JOBS = Object.freeze({ age: 30 * DAY_SECONDS });

/** Retry and retention for every job on every queue, set as the Bull default in `QueueModule`. */
export const DEFAULT_JOB_OPTIONS: Readonly<JobOptions> = Object.freeze({
  attempts: 3,
  backoff: { type: "exponential", delay: 60_000 }, // 1 min, then 2 min
  removeOnComplete: KEEP_COMPLETED_JOBS,
  removeOnFail: KEEP_FAILED_JOBS,
});

export interface JobPolicy extends JobOptions {
  /** Why the job differs from the default. */
  reason: string;
}

const TRANSACTION_JOB: JobPolicy = {
  attempts: 1,
  reason:
    "runs inside a transaction the TransactionManager shares across jobs; after a failure the " +
    "scheduler rolls the whole transaction back, so a retry would write into an aborted transaction",
};

/**
 * Jobs that are not safe to retry or need their own retention, with the reason. Every other job
 * gets `DEFAULT_JOB_OPTIONS`.
 * Jobs that send mail or post to Visual are listed when a second run would repeat the effect;
 * EnterScores (checks toernooi.nl for an existing result first), ChangeDate (sets the same date)
 * and CheckEncounters (notifications are deduplicated by the notifier) are safe to retry.
 */
export const JOB_POLICIES: Readonly<Partial<Record<string, JobPolicy>>> = Object.freeze({
  [Sync.ProcessSyncTournamentEvent]: TRANSACTION_JOB,
  [Sync.ProcessSyncTournamentSubEvent]: TRANSACTION_JOB,
  [Sync.ProcessSyncTournamentDraw]: TRANSACTION_JOB,
  [Sync.ProcessSyncTournamentDrawStanding]: TRANSACTION_JOB,
  [Sync.ProcessSyncTournamentGame]: TRANSACTION_JOB,
  [Sync.ProcessSyncCompetitionDrawStanding]: TRANSACTION_JOB,
  [Ranking.UpdateRanking]: {
    attempts: 1,
    reason:
      "runs for hours and starts points and places jobs outside its own transaction; a retry " +
      "would recalculate on top of a partial run, so it is restarted by hand after a fix",
  },
  [Simulation.CalculatePlace]: {
    attempts: 1,
    reason:
      "stores a new ranking place without an upsert, so a retry after a partly finished run can " +
      "store a second place; the ranking update that queued it fails and is rerun instead",
  },
  [Sync.CheckRanking]: {
    attempts: 1,
    removeOnComplete: true,
    reason:
      "the ranking sync queues one per player (thousands); the next sync checks the player " +
      "again, and retrying all of them while Visual is down would only add load; a completed " +
      "one is removed straight away, since there are thousands per sync",
  },
  [Sync.EnterScores]: {
    removeOnComplete: true,
    removeOnFail: false,
    reason:
      "requestEnterScores and the retry cron use the job, found by its fixed id, as state: a " +
      "completed job must go, or the next request for the encounter is skipped, and a failed " +
      "one must stay, since they read its failedReason. Another job's 30 day trim of the " +
      "failed set still removes it after that",
  },
});

/**
 * The options to queue `name` with: the defaults, the job's policy, then `overrides`.
 * Use it at every `queue.add`, so the policy for a job lives here and not at the call site.
 */
export function jobOptions(name: string, overrides?: JobOptions): JobOptions {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { reason, ...policy } = JOB_POLICIES[name] ?? { reason: "" };
  return { ...DEFAULT_JOB_OPTIONS, ...policy, ...overrides };
}
