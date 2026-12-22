import { configSchema } from "./configuration";

// Same options @nestjs/config uses by default for `validationSchema`.
const validate = (env: Record<string, unknown>) =>
  configSchema.validate(env, { abortEarly: false, allowUnknown: true });

const failingKeys = (env: Record<string, unknown>) =>
  validate(env).error?.details.map((d) => d.path.join(".")) ?? [];

describe("configSchema", () => {
  it("no longer requires LEGACY_CLIENT_URL (the legacy client is gone)", () => {
    expect(failingKeys({})).not.toContain("LEGACY_CLIENT_URL");
  });

  it("still accepts environments that set removed keys", () => {
    const env = { LEGACY_CLIENT_URL: "http://localhost:3000", GRAPH_ID: "x", DB_CACHE_PREFIX: "y" };
    const keys = failingKeys(env);
    expect(keys).not.toContain("LEGACY_CLIENT_URL");
    expect(keys).not.toContain("GRAPH_ID");
    expect(keys).not.toContain("DB_CACHE_PREFIX");
  });

  it("accepts connection pool settings", () => {
    const env = {
      DB_POOL_MAX: "15",
      DB_POOL_MIN: "2",
      DB_POOL_IDLE_MS: "60000",
      DB_POOL_ACQUIRE_MS: "60000",
    };
    expect(failingKeys(env).filter((key) => key.startsWith("DB_POOL"))).toEqual([]);
  });

  it("treats blank pool settings as not set", () => {
    const env = { DB_POOL_MAX: "", DB_POOL_MIN: "", DB_POOL_IDLE_MS: "", DB_POOL_ACQUIRE_MS: "" };
    expect(failingKeys(env).filter((key) => key.startsWith("DB_POOL"))).toEqual([]);
  });

  it("rejects a pool without connections, negative values and times under a second", () => {
    const keys = failingKeys({
      DB_POOL_MAX: "0",
      DB_POOL_MIN: "-1",
      DB_POOL_IDLE_MS: "0",
      DB_POOL_ACQUIRE_MS: "abc",
    });
    expect(keys).toEqual(
      expect.arrayContaining([
        "DB_POOL_MAX",
        "DB_POOL_MIN",
        "DB_POOL_IDLE_MS",
        "DB_POOL_ACQUIRE_MS",
      ])
    );
  });

  describe("API exposure settings (BAD-470)", () => {
    const keysOf = (env: Record<string, unknown>) =>
      failingKeys(env).filter((key) =>
        ["CORS_ORIGINS", "GRAPHQL_INTROSPECTION", "LIST_MAX_TAKE"].includes(key)
      );

    it("accepts them set or blank", () => {
      expect(
        keysOf({
          CORS_ORIGINS: "https://a.example,https://b.example",
          GRAPHQL_INTROSPECTION: "false",
          LIST_MAX_TAKE: "500",
        })
      ).toEqual([]);
      expect(keysOf({ CORS_ORIGINS: "", GRAPHQL_INTROSPECTION: "", LIST_MAX_TAKE: "" })).toEqual(
        []
      );
    });

    it.each([
      ["a host without a scheme", "badman.example"],
      ["a path", "https://badman.example/app"],
      ["a trailing slash", "https://badman.example/"],
      ["a wildcard", "*"],
      ["a default port", "https://badman.example:443"],
      ["one bad entry among good ones", "https://a.example,b.example"],
    ])("rejects CORS_ORIGINS with %s", (_what, value) => {
      expect(keysOf({ CORS_ORIGINS: value })).toEqual(["CORS_ORIGINS"]);
    });

    it("accepts CORS_ORIGINS with a port and spaces around the entries", () => {
      expect(keysOf({ CORS_ORIGINS: " http://localhost:3001 , https://a.example" })).toEqual([]);
    });

    it("rejects a list size under one and a non-boolean introspection", () => {
      expect(keysOf({ GRAPHQL_INTROSPECTION: "maybe", LIST_MAX_TAKE: "0" })).toEqual(
        expect.arrayContaining(["GRAPHQL_INTROSPECTION", "LIST_MAX_TAKE"])
      );
    });
  });

  describe("request limits (BAD-487)", () => {
    const LIMIT_KEYS = [
      "RATE_LIMIT_MODE",
      "GRAPHQL_MAX_DEPTH",
      "GRAPHQL_MAX_COST",
      "RATE_LIMIT_MAX",
      "RATE_LIMIT_WINDOW_MS",
      "RATE_LIMIT_FRONTEND_MAX",
      "RATE_LIMIT_FRONTEND_KEY",
      "TRUST_PROXY_HOPS",
    ];
    const keysOf = (env: Record<string, unknown>) =>
      failingKeys(env).filter((key) => LIMIT_KEYS.includes(key));

    it("accepts them set or blank", () => {
      expect(
        keysOf({
          RATE_LIMIT_MODE: "enforce",
          GRAPHQL_MAX_DEPTH: "12",
          GRAPHQL_MAX_COST: "100000",
          RATE_LIMIT_MAX: "300",
          RATE_LIMIT_WINDOW_MS: "60000",
          RATE_LIMIT_FRONTEND_MAX: "3000",
          RATE_LIMIT_FRONTEND_KEY: "k".repeat(32),
          TRUST_PROXY_HOPS: "1",
        })
      ).toEqual([]);
      expect(keysOf(Object.fromEntries(LIMIT_KEYS.map((key) => [key, ""])))).toEqual([]);
    });

    it.each(["off", "log", "enforce"])("accepts RATE_LIMIT_MODE=%s", (mode) => {
      expect(keysOf({ RATE_LIMIT_MODE: mode })).toEqual([]);
    });

    it("rejects an unknown mode, limits under one, a short window and a short frontend key", () => {
      expect(
        keysOf({
          RATE_LIMIT_MODE: "strict",
          GRAPHQL_MAX_DEPTH: "0",
          GRAPHQL_MAX_COST: "-1",
          RATE_LIMIT_MAX: "0",
          RATE_LIMIT_WINDOW_MS: "500",
          RATE_LIMIT_FRONTEND_MAX: "many",
          RATE_LIMIT_FRONTEND_KEY: "short",
          TRUST_PROXY_HOPS: "-1",
        })
      ).toEqual(expect.arrayContaining(LIMIT_KEYS));
    });
  });

  describe("LOG_LEVEL (BAD-473)", () => {
    const keysOf = (env: Record<string, unknown>) =>
      failingKeys(env).filter((key) => key === "LOG_LEVEL");

    it.each(["error", "warn", "info", "http", "verbose", "debug", "silly"])(
      "accepts %s",
      (level) => {
        expect(keysOf({ LOG_LEVEL: level })).toEqual([]);
      }
    );

    it("treats a blank value as not set", () => {
      expect(keysOf({ LOG_LEVEL: "" })).toEqual([]);
      expect(validate({ LOG_LEVEL: "" }).value.LOG_LEVEL).toBeUndefined();
    });

    it("rejects an unknown level", () => {
      expect(keysOf({ LOG_LEVEL: "loud" })).toEqual(["LOG_LEVEL"]);
    });
  });
});
