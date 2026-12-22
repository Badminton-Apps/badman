import { LOG_LEVELS } from "@badman/utils";
import { format } from "winston";
import { addRequestIdFormat, resolveLogLevel } from "./logging.module";
import { RequestContext } from "./request-context";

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

describe("log levels", () => {
  it("are the winston npm levels, most severe first", () => {
    expect(LOG_LEVELS).toEqual(["error", "warn", "info", "http", "verbose", "debug", "silly"]);
  });
});
