import "reflect-metadata";
import { RequestContext } from "@badman/backend-logging";
import * as Sentry from "@sentry/nestjs";
import { ProcessJob } from "./process-job";

// The key `@Process` stores its options under (@nestjs/bull, bull.constants).
const BULL_MODULE_QUEUE_PROCESS = "bull:module_queue_process";

describe("ProcessJob", () => {
  // Without a DSN Sentry sends nothing, but it sets up the per-async-context scopes the
  // sync worker gets from its instrument.ts.
  beforeAll(() => Sentry.init({}));
  afterAll(() => Sentry.close());

  class Processor {
    prefix = "seen:";

    @ProcessJob({ name: "job-name", concurrency: 2 })
    async handle(_job: unknown) {
      await Promise.resolve();
      return {
        id: this.prefix + RequestContext.currentRequestId(),
        tags: Sentry.getIsolationScope().getScopeData().tags,
      };
    }

    @ProcessJob("by-name")
    byName(_job: unknown, _done?: () => void) {
      return RequestContext.currentRequestId();
    }
  }

  it("stores @Process options on the handler Nest will call", () => {
    expect(Reflect.getMetadata(BULL_MODULE_QUEUE_PROCESS, Processor.prototype.handle)).toEqual({
      name: "job-name",
      concurrency: 2,
    });
    expect(Reflect.getMetadata(BULL_MODULE_QUEUE_PROCESS, Processor.prototype.byName)).toEqual({
      name: "by-name",
    });
  });

  it("runs the handler in the job's request context, with its result and this", async () => {
    const result = await new Processor().handle({ id: 3, queue: { name: "sync" } });
    expect(result.id).toBe("seen:sync:3");
    expect(new Processor().byName({ id: 4, queue: { name: "ranking" } })).toBe("ranking:4");
  });

  it("tags the job's Sentry events with the same id, without leaking to other jobs", async () => {
    const { tags } = await new Processor().handle({ id: 5, queue: { name: "sync" } });
    expect(tags).toMatchObject({ request_id: "sync:5" });
    expect(Sentry.getIsolationScope().getScopeData().tags).not.toHaveProperty("request_id");
  });

  it("keeps the handler's name and arity, which Bull reads to pass a done callback", () => {
    expect(Processor.prototype.handle.name).toBe("handle");
    expect(Processor.prototype.handle.length).toBe(1);
    expect(Processor.prototype.byName.length).toBe(2);
  });
});
