import { format } from "winston";
import { jobRequestId, RunInJobContext } from "./job-context";
import { addRequestIdFormat, resolveLogLevel } from "./logging.module";
import { RequestContext } from "./request-context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("RequestContext", () => {
  it("has no id outside a request", () => {
    expect(RequestContext.currentRequestId()).toBeUndefined();
  });

  it("keeps the id through awaits and timers inside the request", async () => {
    const seen = await RequestContext.run("req-1", async () => {
      await Promise.resolve();
      const fromTimer = await new Promise<string | undefined>((resolve) =>
        setTimeout(() => resolve(RequestContext.currentRequestId()), 1)
      );
      return [RequestContext.currentRequestId(), fromTimer];
    });
    expect(seen).toEqual(["req-1", "req-1"]);
    expect(RequestContext.currentRequestId()).toBeUndefined();
  });

  it("keeps two concurrent requests apart", async () => {
    const run = (id: string, delay: number) =>
      RequestContext.run(id, async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return RequestContext.currentRequestId();
      });
    await expect(Promise.all([run("a", 5), run("b", 1)])).resolves.toEqual(["a", "b"]);
  });

  describe("resolveRequestId", () => {
    it.each(["abc-123", "0b6c3d1e-6c1f-4a7e-9d3b-2f1e4c5a6b7c", "sync:42", "a.b_c"])(
      "keeps a well-formed incoming id %s",
      (id) => {
        expect(RequestContext.resolveRequestId(id)).toBe(id);
      }
    );

    it("takes the first value of a repeated header", () => {
      expect(RequestContext.resolveRequestId(["first", "second"])).toBe("first");
    });

    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["a line break", "abc\ninjected"],
      ["spaces", "abc def"],
      ["too long", "a".repeat(129)],
      ["not a string", 42],
    ])("generates a UUID when the incoming id is %s", (_what, value) => {
      expect(RequestContext.resolveRequestId(value)).toMatch(UUID);
    });
  });
});

describe("addRequestIdFormat", () => {
  const apply = () =>
    addRequestIdFormat().transform({ level: "info", message: "hello" }) as Record<string, unknown>;

  it("adds the current id to the log line", () => {
    expect(RequestContext.run("req-9", apply)["requestId"]).toBe("req-9");
  });

  it("adds nothing outside a request", () => {
    expect(apply()).not.toHaveProperty("requestId");
  });

  it("is a winston format", () => {
    expect(() => format.combine(addRequestIdFormat())).not.toThrow();
  });
});

describe("resolveLogLevel", () => {
  it("defaults to info in production", () => {
    expect(resolveLogLevel("production")).toBe("info");
  });

  it.each(["development", "staging", "test", undefined])("defaults to debug for %s", (env) => {
    expect(resolveLogLevel(env)).toBe("debug");
  });

  it("uses the configured level when set", () => {
    expect(resolveLogLevel("production", "debug")).toBe("debug");
  });
});

describe("job context", () => {
  it("names a job after its queue and id", () => {
    expect(jobRequestId({ id: 42, queue: { name: "sync" } })).toBe("sync:42");
  });

  it("uses the request id the job data carries", () => {
    expect(jobRequestId({ id: 42, data: { requestId: "req-7" }, queue: { name: "sync" } })).toBe(
      "req-7"
    );
  });

  it("ignores a malformed request id in the job data", () => {
    expect(jobRequestId({ id: 42, data: { requestId: "bad id\n" }, queue: { name: "sync" } })).toBe(
      "sync:42"
    );
  });

  it("runs a decorated handler in the job's context and keeps its result and this", async () => {
    class Processor {
      prefix = "seen:";

      @RunInJobContext()
      async handle(_job: unknown) {
        await Promise.resolve();
        return this.prefix + RequestContext.currentRequestId();
      }
    }

    await expect(new Processor().handle({ id: 7, queue: { name: "ranking" } })).resolves.toBe(
      "seen:ranking:7"
    );
    expect(Processor.prototype.handle.name).toBe("handle");
  });
});
