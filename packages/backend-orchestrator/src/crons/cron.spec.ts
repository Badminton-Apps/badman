import { CronJob, RankingSystem } from "@badman/backend-database";
import { jobOptions, Sync } from "@badman/backend-queue";
import { RankingSystems } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { CronService } from "./cron";

/**
 * The "Update Ranking" job never runs for the system the ranking sync fills
 * from the federation's publications (BAD-405, Badminton Vlaanderen S3-V2).
 */
describe("CronService ranking jobs (BAD-405)", () => {
  const service = new CronService({} as never, {} as never, {} as never, {} as never);
  const queueJobsForSystems = (jobs: CronJob[]) =>
    (
      service as unknown as { _queueJobsForSystems: (jobs: CronJob[]) => Promise<void> }
    )._queueJobsForSystems(jobs);

  const federation = {
    id: "system-1",
    name: "BBF Rating",
    rankingSystem: RankingSystems.VISUAL,
    calculateUpdates: true,
  };
  const ownSystem = {
    id: "system-2",
    name: "Simulation",
    rankingSystem: RankingSystems.BVL,
    calculateUpdates: true,
  };

  afterEach(() => jest.restoreAllMocks());

  it("creates the job inactive for a federation system and active for its own", async () => {
    jest.spyOn(RankingSystem, "findAll").mockResolvedValue([federation, ownSystem] as never);
    const findOrCreate = jest
      .spyOn(CronJob, "findOrCreate")
      .mockImplementation(
        async (options) => [{ ...options.defaults } as unknown as CronJob, true] as never
      );
    jest.spyOn(CronJob, "destroy").mockResolvedValue(0);
    const jobs: CronJob[] = [];

    await queueJobsForSystems(jobs);

    const active = Object.fromEntries(
      findOrCreate.mock.calls.map(([options]) => [options.defaults?.name, options.defaults?.active])
    );
    expect(active).toEqual({
      "Update Ranking BBF Rating": false,
      "Update Ranking Simulation": true,
    });
    expect(jobs.map((j) => j.name)).toEqual(["Update Ranking Simulation"]);
  });

  it("switches off an existing job for a federation system and does not schedule it", async () => {
    jest.spyOn(RankingSystem, "findAll").mockResolvedValue([federation] as never);
    jest.spyOn(CronJob, "destroy").mockResolvedValue(0);
    const existing = {
      name: "Update Ranking BBF Rating",
      active: true,
      save: jest.fn(),
    } as unknown as CronJob;
    const jobs = [existing];

    await queueJobsForSystems(jobs);

    expect(existing.active).toBe(false);
    expect(existing.save).toHaveBeenCalled();
    expect(jobs).toEqual([]);
  });
});

describe("CronService queueing (spec 041, FR-031 and FR-034)", () => {
  const syncJob = {
    name: "Sync events",
    cronTime: "0 * * * *",
    meta: { queueName: "sync", jobName: Sync.SyncEvents, arguments: { date: "x" } },
  } as unknown as CronJob;

  function build(queue: { getJobs: jest.Mock; add: jest.Mock }) {
    const registry = { addCronJob: jest.fn() };
    const service = new CronService(queue as never, {} as never, registry as never, {} as never);
    return { service, registry };
  }

  afterEach(() => jest.restoreAllMocks());

  it("queues a manual run with the job's policy and waits for the queue", async () => {
    const queue = { getJobs: jest.fn().mockResolvedValue([]), add: jest.fn() };
    jest.spyOn(Logger.prototype, "log").mockImplementation();

    await build(queue).service.runJob(syncJob);

    expect(queue.add).toHaveBeenCalledWith(
      Sync.SyncEvents,
      { date: "x" },
      jobOptions(Sync.SyncEvents)
    );
  });

  it("fails a manual run when the queue does not accept the job", async () => {
    const queue = {
      getJobs: jest.fn().mockResolvedValue([]),
      add: jest.fn().mockRejectedValue(new Error("redis down")),
    };
    jest.spyOn(Logger.prototype, "log").mockImplementation();

    await expect(build(queue).service.runJob(syncJob)).rejects.toThrow("redis down");
  });

  it("refuses a manual run of a job without a queue or job name", async () => {
    const queue = { getJobs: jest.fn(), add: jest.fn() };

    await expect(
      build(queue).service.runJob({ name: "Broken", meta: {} } as unknown as CronJob)
    ).rejects.toThrow("Job Broken is missing queueName or jobName in meta");
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("does not queue a job that is waiting for a retry", async () => {
    const queue = {
      getJobs: jest.fn().mockResolvedValue([{ name: Sync.SyncEvents }]),
      add: jest.fn(),
    };
    jest.spyOn(Logger.prototype, "log").mockImplementation();

    await build(queue).service.runJob(syncJob);

    expect(queue.getJobs).toHaveBeenCalledWith(["active", "waiting", "delayed"]);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("logs a scheduled tick that could not queue its job", async () => {
    const queue = {
      getJobs: jest.fn().mockResolvedValue([]),
      add: jest.fn().mockRejectedValue(new Error("redis down")),
    };
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation();
    jest.spyOn(Logger.prototype, "verbose").mockImplementation();
    const { service, registry } = build(queue);

    (service as unknown as { _queueSyncJob: (job: CronJob) => void })._queueSyncJob(syncJob);
    const cron = registry.addCronJob.mock.calls[0][1];
    cron.stop();
    await cron.fireOnTick();
    // Cron does not wait for an async tick; let its rejection reach the error handler.
    await new Promise((resolve) => setImmediate(resolve));

    expect(queue.add).toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      "Cron Sync events failed to queue its job",
      expect.stringContaining("redis down")
    );
  });
});
