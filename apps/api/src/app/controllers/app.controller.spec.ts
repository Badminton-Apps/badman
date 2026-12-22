import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Player } from "@badman/backend-database";
import { SyncQueue } from "@badman/backend-queue";
import { UnauthorizedException } from "@nestjs/common";
import { AppController } from "./app.controller";
import versionPackage from "../../version.json";

describe("AppController", () => {
  describe("getVersion", () => {
    it("reports the version baked into the build", () => {
      // getVersion has no runtime dependencies, so the injected collaborators
      // are irrelevant here — pass nulls and assert the pure response shape.
      const controller = new AppController(
        null as never,
        null as never,
        null as never,
        null as never
      );

      expect(controller.getVersion()).toEqual({ version: versionPackage.version });
    });
  });
});

describe("AppController — declared authorization (BAD-468)", () => {
  it.each(["getVersion", "getQueueJob"] as const)("%s is public", async (method) => {
    await expect(authorizationOutcome(AppController, method, { http: true })).resolves.toBe(
      "allowed"
    );
  });
});

/**
 * queue-job is public so its development-only impersonation can run without a
 * login; the handler itself requires change:job for every caller.
 */
describe("AppController.getQueueJob permission", () => {
  const job = {
    job: "Sync",
    queue: SyncQueue,
    jobArgs: {},
    removeOnComplete: true,
    removeOnFail: true,
  } as never;
  const setup = (config: Record<string, unknown> = {}) => {
    const syncQueue = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };
    const controller = new AppController(
      { add: jest.fn() } as never,
      syncQueue as never,
      null as never,
      { get: (key: string) => config[key] } as never
    );
    return { controller, syncQueue };
  };

  afterEach(() => jest.restoreAllMocks());

  it("refuses a caller without a player", async () => {
    const { controller, syncQueue } = setup();
    await expect(controller.getQueueJob(undefined as never, job)).rejects.toThrow(
      UnauthorizedException
    );
    expect(syncQueue.add).not.toHaveBeenCalled();
  });

  it("refuses a player without change:job", async () => {
    const { controller, syncQueue } = setup();
    await expect(
      controller.getQueueJob(testPlayer(["edit:competition"]) as never, job)
    ).rejects.toThrow(UnauthorizedException);
    expect(syncQueue.add).not.toHaveBeenCalled();
  });

  it("queues the job for a player with change:job", async () => {
    const { controller, syncQueue } = setup();
    await controller.getQueueJob(testPlayer(["change:job"], "admin") as never, job);
    expect(syncQueue.add).toHaveBeenCalledWith("Sync", { userId: "admin" }, expect.anything());
  });

  describe("development-only impersonation", () => {
    const devConfig = {
      NODE_ENV: "development",
      DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH: "true",
      DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID: "dev-player",
    };

    it("queues as the configured player when it holds change:job", async () => {
      jest
        .spyOn(Player, "findByPk")
        .mockResolvedValue(testPlayer(["change:job"], "dev-player") as never);
      const { controller, syncQueue } = setup(devConfig);
      await controller.getQueueJob(undefined as never, job);
      expect(syncQueue.add).toHaveBeenCalledWith(
        "Sync",
        { userId: "dev-player" },
        expect.anything()
      );
    });

    it("refuses when the configured player lacks change:job", async () => {
      jest.spyOn(Player, "findByPk").mockResolvedValue(testPlayer([], "dev-player") as never);
      const { controller } = setup(devConfig);
      await expect(controller.getQueueJob(undefined as never, job)).rejects.toThrow(
        UnauthorizedException
      );
    });

    it("never impersonates outside development", async () => {
      const findByPk = jest.spyOn(Player, "findByPk");
      const { controller } = setup({ ...devConfig, NODE_ENV: "production" });
      await expect(controller.getQueueJob(undefined as never, job)).rejects.toThrow(
        UnauthorizedException
      );
      expect(findByPk).not.toHaveBeenCalled();
    });
  });
});
