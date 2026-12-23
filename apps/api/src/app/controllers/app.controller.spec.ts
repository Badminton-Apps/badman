import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { SyncQueue } from "@badman/backend-queue";
import { AppController } from "./app.controller";
import versionPackage from "../../version.json";

describe("AppController", () => {
  describe("getVersion", () => {
    it("reports the version baked into the build", () => {
      // getVersion has no runtime dependencies, so the injected collaborators
      // are irrelevant here — pass nulls and assert the pure response shape.
      const controller = new AppController(null as never, null as never);

      expect(controller.getVersion()).toEqual({ version: versionPackage.version });
    });
  });

  describe("getQueueJob", () => {
    it("queues the job for the caller", async () => {
      const queueJobs = { add: jest.fn().mockResolvedValue({ id: "job-1" }) };
      const controller = new AppController(queueJobs as never, null as never);
      const job = { job: "Sync", queue: SyncQueue, jobArgs: {} } as never;

      await controller.getQueueJob(testPlayer(["change:job"], "admin") as never, job);

      expect(queueJobs.add).toHaveBeenCalledWith("admin", job);
    });
  });
});

describe("AppController — declared authorization (BAD-468, BAD-474)", () => {
  it.each(["getVersion", "getPlanner"] as const)("%s is public", async (method) => {
    await expect(authorizationOutcome(AppController, method, { http: true })).resolves.toBe(
      "allowed"
    );
  });

  it.each([
    [undefined, "UNAUTHENTICATED"],
    [["edit:competition"], "PERMISSION_DENIED"],
    [["change:job"], "allowed"],
  ] as const)("getQueueJob with %j: %s", async (permissions, outcome) => {
    await expect(
      authorizationOutcome(AppController, "getQueueJob", {
        http: true,
        user: permissions ? testPlayer([...permissions]) : undefined,
      })
    ).resolves.toBe(outcome);
  });
});
