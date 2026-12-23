import { RequestContext } from "@badman/backend-logging";
import { Logger } from "@nestjs/common";
import { Job } from "bull";
import * as Sentry from "@sentry/nestjs";
import {
  FailedJobReporter,
  isFinalAttempt,
  jobDataIds,
  reportJobFailure,
  getErrorIdentifier,
} from "./job-failure";

const scope = {
  setFingerprint: jest.fn(),
  setTag: jest.fn(),
  setContext: jest.fn(),
};

jest.mock("@sentry/nestjs", () => ({
  setTag: jest.fn(),
  captureException: jest.fn(),
  captureMessage: jest.fn(),
  withScope: jest.fn((callback: (s: typeof scope) => void) => callback(scope)),
}));

const buildJob = (overrides: Partial<Job> = {}): Job =>
  ({
    id: "42",
    name: "EnterScores",
    queue: { name: "sync" },
    data: { encounterId: "enc-1", fullName: "Jan Janssens" },
    attemptsMade: 3,
    opts: { attempts: 3 },
    finishedOn: 1_700_000_000_000,
    ...overrides,
  }) as unknown as Job;

describe("job failure (spec 041, FR-032)", () => {
  let logger: Logger;
  let errorSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    logger = new Logger("test");
    errorSpy = jest.spyOn(logger, "error").mockImplementation();
    warnSpy = jest.spyOn(logger, "warn").mockImplementation();
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  describe("isFinalAttempt", () => {
    // Bull sets finishedOn only when it moves the job to the failed set, not when it retries.
    it("is final once Bull moved the job to failed", () => {
      expect(isFinalAttempt(buildJob({ attemptsMade: 3, finishedOn: 1 }))).toBe(true);
    });

    it("is not final while Bull will retry the job", () => {
      expect(isFinalAttempt(buildJob({ attemptsMade: 1, finishedOn: undefined }))).toBe(false);
    });

    it("is final for a job that stalled more than allowed, whatever its attempts", () => {
      expect(isFinalAttempt(buildJob({ attemptsMade: 0, finishedOn: 1 }))).toBe(true);
    });

    it("is final for a discarded job with attempts left", () => {
      expect(isFinalAttempt(buildJob({ attemptsMade: 1, finishedOn: 1 }))).toBe(true);
    });
  });

  describe("jobDataIds", () => {
    it("keeps ids and codes and drops everything else", () => {
      expect(
        jobDataIds({
          id: "a",
          encounterId: "enc-1",
          playerIds: ["p-1", "p-2"],
          eventCode: "ABC-123",
          visualCode: 77,
          fullName: "Jan Janssens",
          email: "jan@example.test",
          draws: [{ id: "d-1", name: "A-reeks" }],
          options: { deleteMatches: true },
          userId: { nested: "object" },
        })
      ).toEqual({
        id: "a",
        encounterId: "enc-1",
        playerIds: ["p-1", "p-2"],
        eventCode: "ABC-123",
        visualCode: 77,
      });
    });

    it("drops an id array that holds anything but ids", () => {
      expect(jobDataIds({ playerIds: ["p-1", { name: "Jan" }] })).toEqual({});
    });

    it("returns undefined for data that is not an object", () => {
      expect(jobDataIds(undefined)).toBeUndefined();
      expect(jobDataIds("text")).toBeUndefined();
      expect(jobDataIds(["a"])).toBeUndefined();
    });
  });

  describe("reportJobFailure", () => {
    it("reports the last attempt to Sentry with ids only", () => {
      reportJobFailure(logger, buildJob(), new Error("boom"));

      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      expect(scope.setTag).toHaveBeenCalledWith("queue", "sync");
      expect(scope.setTag).toHaveBeenCalledWith("job_name", "EnterScores");
      expect(scope.setTag).toHaveBeenCalledWith("request_id", "sync:42");
      expect(scope.setTag).toHaveBeenCalledWith("error_identifier", "Error");
      expect(scope.setFingerprint).toHaveBeenCalledWith([
        "sync-job-failed",
        "EnterScores",
        "Error",
      ]);
      const sent = JSON.stringify(scope.setContext.mock.calls);
      expect(sent).not.toContain("enc-1");
      expect(sent).not.toContain("Jan");
    });

    it("tags on its own scope, not globally", () => {
      reportJobFailure(logger, buildJob(), new Error("boom"));

      expect(Sentry.setTag).not.toHaveBeenCalled();
    });

    it("only logs an attempt that will be retried", () => {
      reportJobFailure(
        logger,
        buildJob({ attemptsMade: 1, finishedOn: undefined }),
        new Error("boom")
      );

      expect(Sentry.captureException).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("attempt 1/3"));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("will retry"));
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("logs the last attempt as an error with the job's ids, not its personal data", () => {
      reportJobFailure(logger, buildJob(), new Error("boom"));

      const [message] = errorSpy.mock.calls[0];
      expect(message).toContain("Job 42 (EnterScores) failed [attempt 3/3]");
      expect(message).toContain("enc-1");
      expect(message).toContain("boom");
      expect(message).not.toContain("Jan Janssens");
    });

    it("logs under the job's request id", () => {
      let loggedUnder: string | undefined;
      errorSpy.mockImplementation(() => {
        loggedUnder = RequestContext.currentRequestId();
      });

      reportJobFailure(logger, buildJob(), new Error("boom"));

      expect(loggedUnder).toBe("sync:42");
    });

    it("reports a failure without an error (e.g. a Bull timeout) as a message", () => {
      reportJobFailure(logger, buildJob(), undefined);

      expect(Sentry.captureMessage).toHaveBeenCalledWith(
        "Job 42 (EnterScores) failed: unknown error",
        "error"
      );
      expect(errorSpy.mock.calls[0][0]).toContain("unknown error");
    });
    it("reports a stalled job Bull could no longer load", () => {
      reportJobFailure(
        logger,
        null as unknown as Job,
        new Error("job stalled more than allowable limit")
      );

      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      expect(scope.setTag).toHaveBeenCalledWith("job_name", "unknown");
      expect(errorSpy.mock.calls[0][0]).toContain("job stalled more than allowable limit");
    });
  });

  describe("getErrorIdentifier", () => {
    it("groups by error name and code", () => {
      const withCode = Object.assign(new Error("x"), { code: "ECONNRESET" });
      expect(getErrorIdentifier(withCode)).toBe("Error:ECONNRESET");
      expect(getErrorIdentifier(new TypeError("x"))).toBe("TypeError");
      expect(getErrorIdentifier(new Error("x"))).toBe("Error");
      expect(getErrorIdentifier(undefined)).toBe("unknown");
    });
  });

  describe("FailedJobReporter", () => {
    class TestProcessor extends FailedJobReporter {}

    it("reports a failed job of its queue", () => {
      jest.spyOn(Logger.prototype, "error").mockImplementation();
      const processor = new TestProcessor();

      processor.onJobFailed(buildJob(), new Error("boom"));

      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
    });

    it("listens to its own queue's failed event", () => {
      // @nestjs/bull binds a processor's `@OnQueueFailed` methods to the local `failed` event,
      // walking the prototype chain, so a subclass inherits the listener.
      const metadata = Reflect.getMetadata(
        "bull:module_on_queue_event",
        TestProcessor.prototype.onJobFailed
      );
      expect(metadata).toEqual(expect.objectContaining({ eventName: "failed" }));
    });
  });
});
