import { Ranking, Simulation, Sync } from "./events";
import {
  DEFAULT_JOB_OPTIONS,
  JOB_POLICIES,
  KEEP_COMPLETED_JOBS,
  KEEP_FAILED_JOBS,
  jobOptions,
} from "./job-policy";

const DAY = 24 * 60 * 60;

describe("job policy (spec 041, FR-031)", () => {
  describe("DEFAULT_JOB_OPTIONS", () => {
    it("retries a failed job three times with an exponential backoff from one minute", () => {
      expect(DEFAULT_JOB_OPTIONS.attempts).toBe(3);
      expect(DEFAULT_JOB_OPTIONS.backoff).toEqual({ type: "exponential", delay: 60_000 });
    });

    it("keeps completed jobs for 7 days and failed jobs for 30 days", () => {
      expect(DEFAULT_JOB_OPTIONS.removeOnComplete).toEqual({ age: 7 * DAY });
      expect(DEFAULT_JOB_OPTIONS.removeOnFail).toEqual({ age: 30 * DAY });
    });

    it("bounds retention by age only, since Bull trims the whole set by count", () => {
      // A count trims every job in the queue's completed/failed set, including jobs the
      // TransactionManager and job.finished() callers still wait for.
      expect(KEEP_COMPLETED_JOBS).not.toHaveProperty("count");
      expect(KEEP_FAILED_JOBS).not.toHaveProperty("count");
    });
  });

  describe("JOB_POLICIES", () => {
    it.each([
      Sync.ProcessSyncTournamentEvent,
      Sync.ProcessSyncTournamentSubEvent,
      Sync.ProcessSyncTournamentDraw,
      Sync.ProcessSyncTournamentDrawStanding,
      Sync.ProcessSyncTournamentGame,
      Sync.ProcessSyncCompetitionDrawStanding,
    ])("runs %s, a job inside a shared transaction, once", (name) => {
      expect(jobOptions(name).attempts).toBe(1);
    });

    it.each([Ranking.UpdateRanking, Simulation.CalculatePlace, Sync.CheckRanking])(
      "runs %s once",
      (name) => {
        expect(jobOptions(name).attempts).toBe(1);
      }
    );

    it("removes a completed CheckRanking job straight away", () => {
      expect(jobOptions(Sync.CheckRanking).removeOnComplete).toBe(true);
    });

    it("keeps EnterScores' own retention, since its jobs are state for requestEnterScores", () => {
      // A completed job must go, or the next request for the encounter is skipped; a failed one
      // must stay, since requestEnterScores and the retry cron read its failedReason.
      expect(jobOptions(Sync.EnterScores)).toEqual({
        ...DEFAULT_JOB_OPTIONS,
        removeOnComplete: true,
        removeOnFail: false,
      });
    });

    it.each([
      Sync.SyncEvents,
      Sync.SyncRanking,
      Sync.SyncTwizzit,
      Sync.CheckEncounters,
      Sync.CheckEncounter,
      Sync.RetryFailedEncounterSync,
      Sync.ChangeDate,
      Sync.EnterScores,
      Sync.ScheduleSyncTournamentEvent,
      Sync.ScheduleRecalculateStandingCompetitionDraw,
      Simulation.CalculatePoint,
    ])("retries %s with the default policy", (name) => {
      expect(jobOptions(name).attempts).toBe(3);
    });

    it("gives every policy that is not retried a reason", () => {
      for (const [name, policy] of Object.entries(JOB_POLICIES)) {
        expect({ name, reason: policy.reason }).toEqual({ name, reason: expect.any(String) });
        expect(policy.reason.length).toBeGreaterThan(20);
      }
    });
  });

  describe("jobOptions", () => {
    it("starts from the defaults", () => {
      expect(jobOptions("SomeJob")).toEqual(DEFAULT_JOB_OPTIONS);
    });

    it("keeps the default retention for a single attempt job", () => {
      expect(jobOptions(Simulation.CalculatePlace)).toEqual({
        ...DEFAULT_JOB_OPTIONS,
        attempts: 1,
      });
    });

    it("applies overrides last", () => {
      expect(jobOptions(Sync.ChangeDate, { jobId: "change-date-1", attempts: 5 })).toEqual({
        ...DEFAULT_JOB_OPTIONS,
        jobId: "change-date-1",
        attempts: 5,
      });
    });

    it("does not leak the reason into the Bull options", () => {
      expect(jobOptions(Ranking.UpdateRanking)).not.toHaveProperty("reason");
    });

    it("returns a fresh object each call", () => {
      const options = jobOptions(Sync.ChangeDate);
      options.attempts = 99;
      expect(jobOptions(Sync.ChangeDate).attempts).toBe(3);
    });
  });
});
