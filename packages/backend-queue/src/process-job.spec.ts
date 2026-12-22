import "reflect-metadata";
import { RequestContext } from "@badman/backend-logging";
import * as Sentry from "@sentry/nestjs";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ProcessJob } from "./process-job";

// The key `@Process` stores its options under (@nestjs/bull, bull.constants).
const BULL_MODULE_QUEUE_PROCESS = "bull:module_queue_process";

describe("ProcessJob", () => {
  // Without a DSN Sentry sends nothing, but it sets up the per-async-context scopes the
  // sync worker gets from its instrument.ts.
  beforeAll(() => Sentry.init({}));
  afterAll(() => Sentry.close());

  class Processor {
    @ProcessJob({ name: "job-name", concurrency: 2 })
    async handle(_job: unknown) {
      await Promise.resolve();
      return RequestContext.currentRequestId();
    }

    @ProcessJob("by-name")
    byName(_job: unknown) {
      return RequestContext.currentRequestId();
    }

    @ProcessJob("tagged")
    tags(_job: unknown) {
      return Sentry.getIsolationScope().getScopeData().tags;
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

  it("runs the handler in the job's request context", async () => {
    await expect(new Processor().handle({ id: 3, queue: { name: "sync" } })).resolves.toBe(
      "sync:3"
    );
    expect(new Processor().byName({ id: 4, queue: { name: "ranking" } })).toBe("ranking:4");
  });

  it("tags the job's Sentry events with its request id, without leaking to other jobs", () => {
    expect(new Processor().tags({ id: 5, queue: { name: "sync" } })).toMatchObject({
      request_id: "sync:5",
    });
    expect(Sentry.getIsolationScope().getScopeData().tags).not.toHaveProperty("request_id");
  });
});

/** Every job handler must carry a request id, so no worker may use plain `@Process`. */
describe("job handlers", () => {
  const root = join(__dirname, "..", "..", "..");

  function tsFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      if (entry === "node_modules" || entry === "dist") return [];
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) return tsFiles(path);
      return path.endsWith(".ts") && !path.endsWith(".spec.ts") ? [path] : [];
    });
  }

  it("use @ProcessJob instead of @Process", () => {
    const offenders = [...tsFiles(join(root, "apps")), ...tsFiles(join(root, "packages"))]
      .filter((file) => /@Process\(/.test(readFileSync(file, "utf8")))
      .map((file) => relative(root, file));
    expect(offenders).toEqual([]);
  });

  it("find the worker handlers", () => {
    const handlers = tsFiles(join(root, "apps", "worker")).filter((file) =>
      /@ProcessJob\(/.test(readFileSync(file, "utf8"))
    );
    expect(handlers.length).toBeGreaterThanOrEqual(20);
  });
});
