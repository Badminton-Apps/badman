import { RankingQueue, SyncQueue } from "@badman/backend-queue";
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

  it("adds a ranking job with the default retention", async () => {
    const { service, rankingQueue } = setup();
    await service.add("player-1", { job: "UpdateRanking", queue: RankingQueue } as never);
    expect(rankingQueue.add).toHaveBeenCalledWith(
      "UpdateRanking",
      { userId: "player-1" },
      { removeOnComplete: true, removeOnFail: 50 }
    );
  });

  it("refuses an unknown queue", async () => {
    const { service } = setup();
    await expect(
      service.add("player-1", { job: "X", queue: "other", jobArgs: {} } as never)
    ).rejects.toThrow(HttpException);
  });
});
