import { Queue } from "bull";
import {
  enterScoresJobId,
  isGameNotEntered,
  isResultAlreadyPresent,
  requestEnterScores,
} from "./enter-scores-request";
import { Sync } from "./events";
import { jobOptions } from "./job-policy";

function makeExistingJob(state: string, failedReason?: string, finishedOn?: number) {
  return {
    failedReason,
    finishedOn,
    getState: jest.fn().mockResolvedValue(state),
    retry: jest.fn().mockResolvedValue(undefined),
  };
}

function makeQueue(existingJob: ReturnType<typeof makeExistingJob> | null = null) {
  return {
    getJob: jest.fn().mockResolvedValue(existingJob),
    add: jest.fn().mockResolvedValue(undefined),
  };
}

describe("enterScoresJobId", () => {
  it("is the same id for every request of one encounter", () => {
    expect(enterScoresJobId("enc-1")).toBe("enter-scores-enc-1");
  });
});

describe("isResultAlreadyPresent", () => {
  it("is true when the push was skipped because toernooi.nl already has a result", () => {
    expect(isResultAlreadyPresent("[RESULT_ALREADY_PRESENT] 2 games filled")).toBe(true);
  });

  it.each([
    ["a closed season", "[SEASON_CLOSED] season 2024"],
    ["a real failure", "[SAVE_FAILED] save did not stick"],
    ["the code mid-message", "foo [RESULT_ALREADY_PRESENT] bar"],
    ["no reason", undefined],
  ])("is false for %s", (_, failedReason) => {
    expect(isResultAlreadyPresent(failedReason)).toBe(false);
  });
});

describe("isGameNotEntered", () => {
  it("is true when a played game could not be entered", () => {
    expect(isGameNotEntered("[GAME_NOT_ENTERED] Game 3 (HD3) could not be entered")).toBe(true);
  });

  it.each([
    ["a real failure", "[SAVE_FAILED] save did not stick"],
    ["a skipped push", "[RESULT_ALREADY_PRESENT] 2 games filled"],
    ["the code mid-message", "foo [GAME_NOT_ENTERED] bar"],
    ["no reason", undefined],
  ])("is false for %s", (_, failedReason) => {
    expect(isGameNotEntered(failedReason)).toBe(false);
  });
});

describe("requestEnterScores", () => {
  it("adds a job with the EnterScores policy when the encounter has none", async () => {
    const queue = makeQueue();

    await expect(requestEnterScores(queue as unknown as Queue, "enc-1")).resolves.toEqual({
      outcome: "queued",
    });

    expect(queue.getJob).toHaveBeenCalledWith("enter-scores-enc-1");
    expect(queue.add).toHaveBeenCalledWith(
      Sync.EnterScores,
      { encounterId: "enc-1" },
      { ...jobOptions(Sync.EnterScores), jobId: "enter-scores-enc-1" }
    );
  });

  it("retries a failed job, since add() is ignored while a job with the same id exists", async () => {
    const failed = makeExistingJob("failed", "[SAVE_FAILED] save did not stick");
    const queue = makeQueue(failed);

    await expect(requestEnterScores(queue as unknown as Queue, "enc-1")).resolves.toEqual({
      outcome: "retried",
      failedReason: "[SAVE_FAILED] save did not stick",
    });

    expect(failed.retry).toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("leaves a failed job alone when toernooi.nl already had a result", async () => {
    const skipped = makeExistingJob("failed", "[RESULT_ALREADY_PRESENT] 2 games filled");
    const queue = makeQueue(skipped);

    await expect(requestEnterScores(queue as unknown as Queue, "enc-1")).resolves.toEqual({
      outcome: "skipped",
      reason: "toernooi.nl already has a result",
    });

    expect(skipped.retry).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each(["active", "waiting", "delayed"])(
    "leaves a job that is still %s alone",
    async (state) => {
      const pending = makeExistingJob(state);
      const queue = makeQueue(pending);

      await expect(requestEnterScores(queue as unknown as Queue, "enc-1")).resolves.toEqual({
        outcome: "skipped",
        reason: `EnterScores job is ${state}`,
      });

      expect(pending.retry).not.toHaveBeenCalled();
      expect(queue.add).not.toHaveBeenCalled();
    }
  );

  describe("after GAME_NOT_ENTERED", () => {
    const failedAt = new Date("2026-11-20T10:00:00Z");
    const reason = "[GAME_NOT_ENTERED] Game 3 (HD3) of encounter 43 could not be entered: x";

    it("retries when the data changed after the failure", async () => {
      const failed = makeExistingJob("failed", reason, failedAt.getTime());
      const queue = makeQueue(failed);

      await expect(
        requestEnterScores(queue as unknown as Queue, "enc-1", {
          dataChangedAt: new Date("2026-11-20T10:00:01Z"),
        })
      ).resolves.toEqual({ outcome: "retried", failedReason: reason });

      expect(failed.retry).toHaveBeenCalled();
    });

    it.each([
      ["before the failure", { dataChangedAt: new Date("2026-11-19T10:00:00Z") }],
      ["exactly at the failure", { dataChangedAt: failedAt }],
      ["unknown", { dataChangedAt: undefined }],
      ["not given", undefined],
    ])("skips when the data change is %s", async (_, options) => {
      const failed = makeExistingJob("failed", reason, failedAt.getTime());
      const queue = makeQueue(failed);

      await expect(
        requestEnterScores(queue as unknown as Queue, "enc-1", options)
      ).resolves.toEqual({
        outcome: "skipped",
        reason: "data unchanged since GAME_NOT_ENTERED",
      });

      expect(failed.retry).not.toHaveBeenCalled();
    });

    it("keeps retrying other failures regardless of dataChangedAt", async () => {
      const failed = makeExistingJob("failed", "[SAVE_FAILED] x", failedAt.getTime());
      const queue = makeQueue(failed);

      await expect(
        requestEnterScores(queue as unknown as Queue, "enc-1", {
          dataChangedAt: new Date("2026-01-01T00:00:00Z"),
        })
      ).resolves.toMatchObject({ outcome: "retried" });
    });
  });
});

describe("requestEnterScores after a push finished (spec 041, FR-031)", () => {
  /** A queue that applies a job's own removeOnComplete when the job completes, as Bull does. */
  function bullLikeQueue() {
    const jobs = new Map<string, { opts: { removeOnComplete?: unknown }; state: string }>();
    return {
      jobs,
      getJob: jest.fn(async (id: string) => {
        const job = jobs.get(id);
        return job ? { ...job, getState: async () => job.state } : null;
      }),
      add: jest.fn(async (_name: string, _data: unknown, opts: { jobId: string }) => {
        jobs.set(opts.jobId, { opts, state: "waiting" });
      }),
      complete(id: string) {
        const job = jobs.get(id);
        if (!job) return;
        if (job.opts.removeOnComplete === true) jobs.delete(id);
        else job.state = "completed";
      },
    };
  }

  it("queues a new push once the previous one completed", async () => {
    const queue = bullLikeQueue();

    await requestEnterScores(queue as unknown as Queue, "enc-1");
    queue.complete("enter-scores-enc-1");

    await expect(requestEnterScores(queue as unknown as Queue, "enc-1")).resolves.toEqual({
      outcome: "queued",
    });
    expect(queue.add).toHaveBeenCalledTimes(2);
  });
});
