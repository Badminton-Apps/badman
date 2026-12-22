import { jobOptions, Ranking, RankingQueue, Sync, SyncQueue } from "@badman/backend-queue";
import { HttpException } from "@nestjs/common";
import { QueueJobService } from "./queue-job.service";

describe("QueueJobService", () => {
  const setup = () => {
    const rankingQueue = { add: jest.fn().mockResolvedValue({ id: "r" }) };
    const syncQueue = { add: jest.fn().mockResolvedValue({ id: "s" }) };
    const service = new QueueJobService(rankingQueue as never, syncQueue as never);
    return { service, rankingQueue, syncQueue };
  };

  it("adds a sync job with the user id in its arguments", async () => {
    const { service, syncQueue } = setup();
    await service.add("player-1", {
      job: "Sync",
      queue: SyncQueue,
      jobArgs: { eventId: "e" },
    } as never);
    expect(syncQueue.add).toHaveBeenCalledWith(
      "Sync",
      { eventId: "e", userId: "player-1" },
      expect.anything()
    );
  });

  it.each([
    [SyncQueue, Sync.SyncEvents, "syncQueue"],
    [RankingQueue, Ranking.UpdateRanking, "rankingQueue"],
  ] as const)("adds a %s job with its policy (spec 041, FR-031)", async (queue, job, key) => {
    const built = setup();
    await built.service.add("player-1", { job, queue, jobArgs: {} });
    expect(built[key].add).toHaveBeenCalledWith(job, { userId: "player-1" }, jobOptions(job));
  });

  it("fails when the queue does not accept the job (spec 041, FR-034)", async () => {
    const { service, syncQueue } = setup();
    syncQueue.add.mockRejectedValue(new Error("redis down"));
    await expect(
      service.add("player-1", { job: Sync.SyncEvents, queue: SyncQueue, jobArgs: {} })
    ).rejects.toThrow("redis down");
  });

  it("refuses an unknown queue", async () => {
    const { service } = setup();
    await expect(
      service.add("player-1", { job: "X", queue: "other", jobArgs: {} } as never)
    ).rejects.toThrow(HttpException);
  });
});
