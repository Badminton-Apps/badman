import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Player } from "@badman/backend-database";
import { SyncQueue } from "@badman/backend-queue";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { DevQueueJobController } from "./dev-queue-job.controller";

describe("DevQueueJobController", () => {
  const job = { job: "Sync", queue: SyncQueue, jobArgs: {} } as never;
  const devConfig = {
    NODE_ENV: "development",
    DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH: "true",
    DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID: "dev-player",
  };
  const setup = (config: Record<string, unknown>) => {
    const queueJobs = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };
    const controller = new DevQueueJobController(
      queueJobs as never,
      { get: (key: string) => config[key] } as never
    );
    return { controller, queueJobs };
  };

  afterEach(() => jest.restoreAllMocks());

  it("is public, so local scripts can call it without a login", async () => {
    await expect(
      authorizationOutcome(DevQueueJobController, "queueJobAsDevPlayer", { http: true })
    ).resolves.toBe("allowed");
  });

  it("queues as the configured player when it holds change:job", async () => {
    jest
      .spyOn(Player, "findByPk")
      .mockResolvedValue(testPlayer(["change:job"], "dev-player") as never);
    const { controller, queueJobs } = setup(devConfig);

    await controller.queueJobAsDevPlayer(job);

    expect(queueJobs.add).toHaveBeenCalledWith("dev-player", job);
  });

  it("refuses when the configured player lacks change:job", async () => {
    jest.spyOn(Player, "findByPk").mockResolvedValue(testPlayer([], "dev-player") as never);
    const { controller, queueJobs } = setup(devConfig);

    await expect(controller.queueJobAsDevPlayer(job)).rejects.toThrow(ForbiddenException);
    expect(queueJobs.add).not.toHaveBeenCalled();
  });

  it.each([
    ["outside development", { ...devConfig, NODE_ENV: "production" }],
    ["without the opt-in", { ...devConfig, DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH: undefined }],
    ["without a player", { ...devConfig, DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID: undefined }],
  ])("does not exist %s", async (_, config) => {
    const findByPk = jest.spyOn(Player, "findByPk");
    const { controller, queueJobs } = setup(config);

    await expect(controller.queueJobAsDevPlayer(job)).rejects.toThrow(NotFoundException);
    expect(findByPk).not.toHaveBeenCalled();
    expect(queueJobs.add).not.toHaveBeenCalled();
  });
});
