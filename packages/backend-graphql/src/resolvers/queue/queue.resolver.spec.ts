import { expectRequiresAny } from "@badman/backend-authorization";
import { Player } from "@badman/backend-database";
import { Badminton, RankingQueue, SyncQueue } from "@badman/backend-queue";
import { getQueueToken } from "@nestjs/bull";
import { Test, TestingModule } from "@nestjs/testing";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../utils/error-codes";
import { QueueResolver } from "./queue.resolver";

type MockQueue = {
  getWaitingCount: jest.Mock;
  getActiveCount: jest.Mock;
  getCompletedCount: jest.Mock;
  getFailedCount: jest.Mock;
  getDelayedCount: jest.Mock;
  getFailed: jest.Mock;
  getActive: jest.Mock;
  getWaiting: jest.Mock;
  getDelayed: jest.Mock;
  getJob: jest.Mock;
};

const buildQueue = (counts = 0): MockQueue => ({
  getWaitingCount: jest.fn().mockResolvedValue(counts),
  getActiveCount: jest.fn().mockResolvedValue(counts),
  getCompletedCount: jest.fn().mockResolvedValue(counts),
  getFailedCount: jest.fn().mockResolvedValue(counts),
  getDelayedCount: jest.fn().mockResolvedValue(counts),
  getFailed: jest.fn().mockResolvedValue([]),
  getActive: jest.fn().mockResolvedValue([]),
  getWaiting: jest.fn().mockResolvedValue([]),
  getDelayed: jest.fn().mockResolvedValue([]),
  getJob: jest.fn().mockResolvedValue(null),
});

const buildUser = (allowed: boolean) =>
  ({
    id: "user-uuid",
    hasAnyPermission: jest.fn().mockResolvedValue(allowed),
  }) as unknown as Player;

describe("QueueResolver", () => {
  let resolver: QueueResolver;
  let syncQueue: MockQueue;
  let rankingQueue: MockQueue;
  let pointsQueue: MockQueue;
  let placesQueue: MockQueue;

  beforeEach(async () => {
    syncQueue = buildQueue(1);
    rankingQueue = buildQueue(2);
    pointsQueue = buildQueue(3);
    placesQueue = buildQueue(4);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QueueResolver,
        { provide: getQueueToken(SyncQueue), useValue: syncQueue },
        { provide: getQueueToken(RankingQueue), useValue: rankingQueue },
        { provide: getQueueToken(Badminton.Belgium.Flanders.Points), useValue: pointsQueue },
        { provide: getQueueToken(Badminton.Belgium.Flanders.Places), useValue: placesQueue },
      ],
    }).compile();

    resolver = module.get<QueueResolver>(QueueResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("queueStats (query)", () => {
    it("aggregates counters for every queue (spec 041, FR-033)", async () => {
      const result = await resolver.queueStats();

      expect(result).toEqual([
        { name: "sync", waiting: 1, active: 1, completed: 1, failed: 1, delayed: 1 },
        { name: "ranking", waiting: 2, active: 2, completed: 2, failed: 2, delayed: 2 },
        {
          name: "badminton-belgium-flanders-points",
          waiting: 3,
          active: 3,
          completed: 3,
          failed: 3,
          delayed: 3,
        },
        {
          name: "badminton-belgium-flanders-places",
          waiting: 4,
          active: 4,
          completed: 4,
          failed: 4,
          delayed: 4,
        },
      ]);
    });
  });

  describe("queueJobs (query)", () => {
    it("maps bull jobs onto the transport shape", async () => {
      syncQueue.getFailed.mockResolvedValue([
        {
          id: 42,
          name: "SyncEvents",
          queue: { name: "sync" },
          data: { id: "abc" },
          failedReason: "boom",
          attemptsMade: 2,
          opts: { attempts: 3 },
          processedOn: 1_700_000_000_000,
          finishedOn: 1_700_000_060_000,
        },
      ]);

      const [job] = await resolver.queueJobs(buildUser(true), "sync", "failed", 50);

      expect(job).toEqual({
        id: "42",
        queue: "sync",
        name: "SyncEvents",
        state: "failed",
        data: JSON.stringify({ id: "abc" }),
        requestId: "sync:42",
        failedReason: "boom",
        attemptsMade: 2,
        attemptsTotal: 3,
        processedOn: new Date(1_700_000_000_000),
        finishedOn: new Date(1_700_000_060_000),
      });
    });

    it.each([
      ["points", Badminton.Belgium.Flanders.Points, () => pointsQueue],
      ["places", Badminton.Belgium.Flanders.Places, () => placesQueue],
    ])("lists the failed jobs of the %s queue (spec 041, FR-033)", async (_, name, queue) => {
      queue().getFailed.mockResolvedValue([
        { id: 7, name: "CalculatePlace", queue: { name }, data: {}, opts: { attempts: 1 } },
      ]);

      const result = await resolver.queueJobs(buildUser(true), name, "failed", 50);

      expect(queue().getFailed).toHaveBeenCalledWith(0, 49);
      expect(result).toEqual([
        expect.objectContaining({ id: "7", queue: name, state: "failed", requestId: `${name}:7` }),
      ]);
    });

    it("returns only the ids of a job's data, never personal data (spec 041, FR-037)", async () => {
      syncQueue.getFailed.mockResolvedValue([
        {
          id: 8,
          name: "ProcessSyncTournamentSubEvent",
          data: {
            transactionId: "t-1",
            eventId: "e-1",
            subEventCode: "12",
            draws: [{ id: "d-1", name: "A-reeks" }],
            fullName: "Jan Janssens",
          },
          opts: {},
        },
      ]);

      const [job] = await resolver.queueJobs(buildUser(true), "sync", "failed", 50);

      expect(JSON.parse(job.data as string)).toEqual({
        transactionId: "t-1",
        eventId: "e-1",
        subEventCode: "12",
      });
    });

    it("defaults attemptsTotal to 1 when the job carries no attempts option", async () => {
      syncQueue.getWaiting.mockResolvedValue([{ id: 1, name: "SyncEvents", opts: {} }]);

      const [job] = await resolver.queueJobs(buildUser(true), "sync", "waiting", 50);

      expect(job.attemptsTotal).toBe(1);
      expect(job.attemptsMade).toBe(0);
    });

    it("converts limit into an inclusive bull range and caps it", async () => {
      await resolver.queueJobs(buildUser(true), "sync", "active", 10);
      expect(syncQueue.getActive).toHaveBeenCalledWith(0, 9);

      await resolver.queueJobs(buildUser(true), "sync", "active", 5000);
      expect(syncQueue.getActive).toHaveBeenLastCalledWith(0, 199);
    });

    it("returns nothing for a non-positive or missing limit", async () => {
      for (const limit of [0, -1, null, undefined]) {
        await expect(
          resolver.queueJobs(buildUser(true), "sync", "active", limit as number)
        ).resolves.toEqual([]);
      }

      expect(syncQueue.getActive).not.toHaveBeenCalled();
    });

    it("lists delayed jobs, where retries wait during their backoff", async () => {
      syncQueue.getDelayed.mockResolvedValue([
        {
          id: 11,
          name: "EnterScores",
          data: { encounterId: "enc-1" },
          attemptsMade: 1,
          opts: { attempts: 3 },
        },
      ]);

      const result = await resolver.queueJobs(buildUser(true), "sync", "delayed", 10);

      expect(syncQueue.getDelayed).toHaveBeenCalledWith(0, 9);
      expect(result).toEqual([expect.objectContaining({ id: "11", state: "delayed" })]);
    });

    it("rejects an unknown queue with BAD_USER_INPUT", async () => {
      expect.assertions(2);
      try {
        await resolver.queueJobs(buildUser(true), "nope", "failed", 50);
      } catch (error) {
        expect(error).toBeInstanceOf(GraphQLError);
        expect((error as GraphQLError).extensions.code).toBe(ErrorCode.BAD_USER_INPUT);
      }
    });

    it("rejects an unknown state with BAD_USER_INPUT", async () => {
      expect.assertions(2);
      try {
        await resolver.queueJobs(buildUser(true), "sync", "completed", 50);
      } catch (error) {
        expect(error).toBeInstanceOf(GraphQLError);
        expect((error as GraphQLError).extensions.code).toBe(ErrorCode.BAD_USER_INPUT);
      }
    });
  });

  describe("retryQueueJob (mutation)", () => {
    it("rejects a job that no longer exists with QUEUE_JOB_NOT_FOUND", async () => {
      syncQueue.getJob.mockResolvedValue(null);

      expect.assertions(2);
      try {
        await resolver.retryQueueJob(buildUser(true), "sync", "missing");
      } catch (error) {
        expect(error).toBeInstanceOf(GraphQLError);
        expect((error as GraphQLError).extensions.code).toBe(ErrorCode.QUEUE_JOB_NOT_FOUND);
      }
    });

    it("rejects a job that is not failed with INVALID_STATE", async () => {
      const retry = jest.fn();
      syncQueue.getJob.mockResolvedValue({
        id: 7,
        name: "SyncEvents",
        opts: {},
        getState: jest.fn().mockResolvedValue("active"),
        retry,
      });

      expect.assertions(3);
      try {
        await resolver.retryQueueJob(buildUser(true), "sync", "7");
      } catch (error) {
        expect(error).toBeInstanceOf(GraphQLError);
        expect((error as GraphQLError).extensions.code).toBe(ErrorCode.INVALID_STATE);
      }
      expect(retry).not.toHaveBeenCalled();
    });

    it("retries a failed job and reports it as waiting", async () => {
      const retry = jest.fn().mockResolvedValue(undefined);
      syncQueue.getJob.mockResolvedValue({
        id: 7,
        name: "SyncEvents",
        data: { id: "abc" },
        failedReason: "boom",
        attemptsMade: 3,
        opts: { attempts: 3 },
        getState: jest.fn().mockResolvedValue("failed"),
        retry,
      });

      const result = await resolver.retryQueueJob(buildUser(true), "sync", "7");

      expect(retry).toHaveBeenCalledTimes(1);
      expect(result.id).toBe("7");
      expect(result.state).toBe("waiting");
      expect(result.queue).toBe("sync");
    });

    it("reports the failure it retried, which Bull clears on retry", async () => {
      const job = {
        id: 7,
        name: "EnterScores",
        failedReason: "[SAVE_FAILED] save did not stick",
        attemptsMade: 3,
        opts: { attempts: 3 },
        getState: jest.fn().mockResolvedValue("failed"),
        retry: jest.fn(async () => {
          job.failedReason = null as unknown as string;
        }),
      };
      syncQueue.getJob.mockResolvedValue(job);

      const result = await resolver.retryQueueJob(buildUser(true), "sync", "7");

      expect(result.failedReason).toBe("[SAVE_FAILED] save did not stick");
      expect(result.state).toBe("waiting");
    });

    it.each([
      ["Couldn't retry job: The job doesn't exist", ErrorCode.QUEUE_JOB_NOT_FOUND],
      ["Couldn't retry job: The job is locked", ErrorCode.INVALID_STATE],
      [
        "Couldn't retry job: The job has been already retried or has not failed",
        ErrorCode.INVALID_STATE,
      ],
    ])("maps Bull's retry race '%s' to %s", async (message, code) => {
      syncQueue.getJob.mockResolvedValue({
        id: 7,
        name: "SyncEvents",
        opts: {},
        getState: jest.fn().mockResolvedValue("failed"),
        retry: jest.fn().mockRejectedValue(new Error(message)),
      });

      expect.assertions(2);
      try {
        await resolver.retryQueueJob(buildUser(true), "sync", "7");
      } catch (error) {
        expect(error).toBeInstanceOf(GraphQLError);
        expect((error as GraphQLError).extensions.code).toBe(code);
      }
    });

    it("rethrows an unexpected retry error unchanged", async () => {
      const failure = new Error("redis down");
      syncQueue.getJob.mockResolvedValue({
        id: 7,
        name: "SyncEvents",
        opts: {},
        getState: jest.fn().mockResolvedValue("failed"),
        retry: jest.fn().mockRejectedValue(failure),
      });

      await expect(resolver.retryQueueJob(buildUser(true), "sync", "7")).rejects.toBe(failure);
    });

    it("resolves the job from the queue that was named", async () => {
      rankingQueue.getJob.mockResolvedValue({
        id: 9,
        name: "UpdateRanking",
        opts: {},
        getState: jest.fn().mockResolvedValue("failed"),
        retry: jest.fn().mockResolvedValue(undefined),
      });

      const result = await resolver.retryQueueJob(buildUser(true), "ranking", "9");

      expect(result.queue).toBe("ranking");
      expect(syncQueue.getJob).not.toHaveBeenCalled();
    });
  });
  describe("removeQueueJob (mutation, spec 041, FR-033)", () => {
    const failedJob = (remove = jest.fn().mockResolvedValue(undefined)) => ({
      id: 7,
      name: "SyncEvents",
      data: { eventId: "e-1" },
      failedReason: "boom",
      attemptsMade: 3,
      opts: { attempts: 3 },
      getState: jest.fn().mockResolvedValue("failed"),
      remove,
    });

    it("discards a failed job and reports it as removed", async () => {
      const job = failedJob();
      placesQueue.getJob.mockResolvedValue(job);

      const result = await resolver.removeQueueJob(
        buildUser(true),
        Badminton.Belgium.Flanders.Places,
        "7"
      );

      expect(job.remove).toHaveBeenCalled();
      expect(result).toEqual(
        expect.objectContaining({ id: "7", state: "removed", failedReason: "boom" })
      );
    });

    it("rejects a job that no longer exists with QUEUE_JOB_NOT_FOUND", async () => {
      syncQueue.getJob.mockResolvedValue(null);

      const error = await resolver.removeQueueJob(buildUser(true), "sync", "7").catch((e) => e);

      expect(error).toBeInstanceOf(GraphQLError);
      expect((error as GraphQLError).extensions.code).toBe(ErrorCode.QUEUE_JOB_NOT_FOUND);
    });

    it("only discards a failed job", async () => {
      const job = { ...failedJob(), getState: jest.fn().mockResolvedValue("waiting") };
      syncQueue.getJob.mockResolvedValue(job);

      const error = await resolver.removeQueueJob(buildUser(true), "sync", "7").catch((e) => e);

      expect((error as GraphQLError).extensions.code).toBe(ErrorCode.INVALID_STATE);
      expect(job.remove).not.toHaveBeenCalled();
    });

    it("reports a job a worker locked after the check with INVALID_STATE", async () => {
      // A retry from another admin can hand the job to a worker between getState and remove.
      syncQueue.getJob.mockResolvedValue(
        failedJob(jest.fn().mockRejectedValue(new Error("Could not remove job 7")))
      );

      const error = await resolver.removeQueueJob(buildUser(true), "sync", "7").catch((e) => e);

      expect((error as GraphQLError).extensions.code).toBe(ErrorCode.INVALID_STATE);
    });
  });
});

describe("QueueResolver authorization (declared policies)", () => {
  it.each(["queueStats", "queueJobs", "retryQueueJob", "removeQueueJob"] as const)(
    "%s needs change:job",
    async (method) => {
      await expectRequiresAny(QueueResolver, method, ["change:job"], {
        refused: ["edit:competition"],
      });
    }
  );
});
