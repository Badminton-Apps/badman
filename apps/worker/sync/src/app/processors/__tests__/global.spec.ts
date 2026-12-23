import { Test, TestingModule } from "@nestjs/testing";
import { Logger } from "@nestjs/common";
import { GlobalConsumer } from "../global";
import { SyncQueue } from "@badman/backend-queue";
import { Job, Queue } from "bull";
import * as Sentry from "@sentry/nestjs";

const scope = {
  setFingerprint: jest.fn(),
  setTag: jest.fn(),
  setContext: jest.fn(),
};

jest.mock("@sentry/nestjs", () => ({
  setTag: jest.fn(),
  setContext: jest.fn(),
  captureException: jest.fn(),
  captureMessage: jest.fn(),
  withScope: jest.fn((callback: (s: typeof scope) => void) => callback(scope)),
}));

describe("GlobalConsumer", () => {
  let consumer: GlobalConsumer;
  let mockQueue: Partial<Queue>;
  let loggerErrorSpy: jest.SpyInstance;

  beforeEach(async () => {
    mockQueue = {
      getJob: jest.fn(),
      on: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GlobalConsumer,
        {
          provide: `BullQueue_${SyncQueue}`,
          useValue: mockQueue,
        },
      ],
    }).compile();

    consumer = module.get<GlobalConsumer>(GlobalConsumer);
    loggerErrorSpy = jest.spyOn(Logger.prototype, "error").mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  describe("failed jobs (spec 041, FR-032)", () => {
    const job = (attemptsMade: number, finishedOn?: number) =>
      ({
        id: "job-123",
        name: "EnterScores",
        queue: { name: SyncQueue },
        data: { encounterId: "enc-1" },
        attemptsMade,
        opts: { attempts: 3 },
        finishedOn,
      }) as unknown as Job;

    it("reports the last attempt of a failed job to Sentry under its request id", () => {
      consumer.onJobFailed(job(3, 1_700_000_000_000), new Error("boom"));

      expect(Sentry.captureException).toHaveBeenCalledTimes(1);
      expect(scope.setTag).toHaveBeenCalledWith("request_id", `${SyncQueue}:job-123`);
      expect(loggerErrorSpy).toHaveBeenCalledWith(
        expect.stringContaining("Job job-123 (EnterScores) failed [attempt 3/3]"),
        expect.anything()
      );
    });

    it("only logs an attempt that Bull will retry", () => {
      const warnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation();

      consumer.onJobFailed(job(1), new Error("boom"));

      expect(Sentry.captureException).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("will retry"));
    });

    it("tags a queue error on its own scope, not globally", () => {
      consumer.onGlobalError(new Error("redis down"));

      expect(Sentry.setTag).not.toHaveBeenCalled();
      expect(scope.setTag).toHaveBeenCalledWith("queue", SyncQueue);
    });
  });

  describe("onModuleInit", () => {
    it("registers stalled event listener", () => {
      consumer.onModuleInit();

      expect(mockQueue.on).toHaveBeenCalledWith("stalled", expect.any(Function));
    });

    it("logs when job stalls", () => {
      consumer.onModuleInit();

      const stalledHandler = (mockQueue.on as jest.Mock).mock.calls.find(
        (call) => call[0] === "stalled"
      )?.[1];

      if (!stalledHandler) throw new Error("stalled handler not registered");

      const mockStalledJob = {
        id: "stalled-job",
        name: "sync-events",
      } as Partial<Job>;

      const loggerWarnSpy = jest.spyOn(Logger.prototype, "warn").mockImplementation();
      stalledHandler(mockStalledJob);

      expect(loggerWarnSpy).toHaveBeenCalledWith(expect.stringContaining("stalled-job"));
      loggerWarnSpy.mockRestore();
    });
  });
});
