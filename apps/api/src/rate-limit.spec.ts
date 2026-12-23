import {
  callerKey,
  DEFAULT_RATE_LIMIT_FRONTEND_MAX,
  DEFAULT_RATE_LIMIT_MODE,
  DEFAULT_RATE_LIMIT_MAX,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  FRONTEND_BUCKET,
  FRONTEND_KEY_HEADER,
  isFrontendKey,
  isUnlimited,
  keyTypeOf,
  OverLimitTracker,
  rateLimitedBody,
  rateLimitSettings,
  trustProxyHops,
} from "./rate-limit";

const FRONTEND_KEY = "f".repeat(40);
const noLogin = jest.fn(async () => undefined);
const loginOf = (sub: string) => jest.fn(async () => sub);

describe("rate limit (BAD-487)", () => {
  describe("rateLimitSettings", () => {
    it("uses the defaults when nothing is configured", () => {
      expect(rateLimitSettings({})).toEqual({
        mode: "log",
        max: DEFAULT_RATE_LIMIT_MAX,
        windowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
        frontendMax: DEFAULT_RATE_LIMIT_FRONTEND_MAX,
      });
      expect(
        rateLimitSettings({
          RATE_LIMIT_MODE: "",
          RATE_LIMIT_MAX: "",
          RATE_LIMIT_WINDOW_MS: "",
          RATE_LIMIT_FRONTEND_MAX: "",
          RATE_LIMIT_FRONTEND_KEY: " ",
        })
      ).toEqual(rateLimitSettings({}));
    });

    it("takes the configured values", () => {
      expect(
        rateLimitSettings({
          RATE_LIMIT_MODE: "enforce",
          RATE_LIMIT_MAX: "50",
          RATE_LIMIT_WINDOW_MS: 10_000,
          RATE_LIMIT_FRONTEND_MAX: "900",
          RATE_LIMIT_FRONTEND_KEY: FRONTEND_KEY,
        })
      ).toEqual({
        mode: "enforce",
        max: 50,
        windowMs: 10_000,
        frontendMax: 900,
        frontendKey: FRONTEND_KEY,
      });
    });

    it("only warns by default: enforcing needs RATE_LIMIT_MODE=enforce", () => {
      expect(DEFAULT_RATE_LIMIT_MODE).toBe("log");
      expect(rateLimitSettings({ RATE_LIMIT_MODE: "off" }).mode).toBe("off");
      expect(rateLimitSettings({ RATE_LIMIT_MODE: "strict" }).mode).toBe("log");
    });
  });

  describe("trustProxyHops", () => {
    it.each(["production", "staging"])("trusts one proxy by default in %s", (env) => {
      expect(trustProxyHops(env, undefined)).toBe(1);
    });

    it.each(["development", "test", undefined])("trusts no proxy by default in %s", (env) => {
      expect(trustProxyHops(env, "")).toBe(0);
    });

    it("follows TRUST_PROXY_HOPS", () => {
      expect(trustProxyHops("production", "2")).toBe(2);
      expect(trustProxyHops("production", 0)).toBe(0);
      expect(trustProxyHops("development", "1")).toBe(1);
    });
  });

  describe("callerKey", () => {
    it("counts a login's requests together, whatever the IP", async () => {
      const login = loginOf("auth0|player-1");
      await expect(
        callerKey({ headers: { authorization: "Bearer t" }, ip: "1.1.1.1" }, {}, login)
      ).resolves.toBe("login:auth0|player-1");
      await expect(
        callerKey({ headers: { authorization: "Bearer t" }, ip: "2.2.2.2" }, {}, login)
      ).resolves.toBe("login:auth0|player-1");
    });

    it("counts a request without a valid login by its IP", async () => {
      await expect(callerKey({ headers: {}, ip: "1.1.1.1" }, {}, noLogin)).resolves.toBe(
        "ip:1.1.1.1"
      );
    });

    it("counts an IPv6 client by its /64 block", async () => {
      await expect(
        callerKey({ headers: {}, ip: "2001:db8:1:2:aaaa::1" }, {}, noLogin)
      ).resolves.toBe(await callerKey({ headers: {}, ip: "2001:db8:1:2:bbbb::9" }, {}, noLogin));
    });

    it("gives the frontend server's requests without a login their own bucket", async () => {
      const headers = { [FRONTEND_KEY_HEADER]: FRONTEND_KEY };
      await expect(
        callerKey({ headers, ip: "10.0.0.1" }, { frontendKey: FRONTEND_KEY }, noLogin)
      ).resolves.toBe(FRONTEND_BUCKET);
    });

    it("keeps counting a logged-in user by login when the frontend server sends the key", async () => {
      const headers = { [FRONTEND_KEY_HEADER]: FRONTEND_KEY, authorization: "Bearer t" };
      await expect(
        callerKey({ headers, ip: "10.0.0.1" }, { frontendKey: FRONTEND_KEY }, loginOf("auth0|p"))
      ).resolves.toBe("login:auth0|p");
    });

    it("counts a wrong frontend key, or any key while none is configured, by IP", async () => {
      await expect(
        callerKey(
          { headers: { [FRONTEND_KEY_HEADER]: "guess" }, ip: "3.3.3.3" },
          { frontendKey: FRONTEND_KEY },
          noLogin
        )
      ).resolves.toBe("ip:3.3.3.3");
      await expect(
        callerKey({ headers: { [FRONTEND_KEY_HEADER]: "" }, ip: "3.3.3.3" }, {}, noLogin)
      ).resolves.toBe("ip:3.3.3.3");
    });
  });

  describe("keyTypeOf", () => {
    it("names what a key stands for without the key", () => {
      expect(keyTypeOf("login:auth0|p")).toBe("login");
      expect(keyTypeOf("ip:1.1.1.1")).toBe("ip");
      expect(keyTypeOf(FRONTEND_BUCKET)).toBe("frontend");
    });
  });

  describe("OverLimitTracker", () => {
    it("reports the first time a key goes over in a window, then counts", () => {
      const tracker = new OverLimitTracker();
      expect(tracker.record("ip:1", 1000, 0)).toEqual({ first: true, over: 1 });
      expect(tracker.record("ip:1", 1000, 500)).toEqual({ first: false, over: 2 });
      expect(tracker.record("ip:2", 1000, 500)).toEqual({ first: true, over: 1 });
    });

    it("reports a key again in its next window", () => {
      const tracker = new OverLimitTracker();
      tracker.record("ip:1", 1000, 0);
      expect(tracker.record("ip:1", 1000, 1000)).toEqual({ first: true, over: 1 });
    });
  });

  describe("isFrontendKey", () => {
    it("accepts only the configured key", () => {
      expect(isFrontendKey(FRONTEND_KEY, FRONTEND_KEY)).toBe(true);
      expect(isFrontendKey(`${FRONTEND_KEY}x`, FRONTEND_KEY)).toBe(false);
      expect(isFrontendKey(["a"], FRONTEND_KEY)).toBe(false);
      expect(isFrontendKey(undefined, undefined)).toBe(false);
    });
  });

  describe("isUnlimited", () => {
    it.each(["/api/health", "/api/health/ping", "/api/health/", "/api/v1/cp/webhook?run=1"])(
      "does not limit %s",
      (url) => {
        expect(isUnlimited({ method: "GET", url })).toBe(true);
      }
    );

    it("does not limit CORS preflights", () => {
      expect(isUnlimited({ method: "OPTIONS", url: "/graphql" })).toBe(true);
    });

    it.each(["/graphql", "/api/v1/version", "/api/v1/calendar/team", "/api/healthz"])(
      "limits %s",
      (url) => {
        expect(isUnlimited({ method: "POST", url })).toBe(false);
      }
    );
  });

  describe("rateLimitedBody", () => {
    it("answers the GraphQL route with a GraphQL error carrying RATE_LIMITED", () => {
      expect(rateLimitedBody("/graphql", 42)).toEqual({
        errors: [
          expect.objectContaining({
            extensions: expect.objectContaining({ code: "RATE_LIMITED", retryAfter: 42 }),
          }),
        ],
      });
    });

    it("answers other routes with the API's error body", () => {
      expect(rateLimitedBody("/api/v1/version?x=1", 5)).toEqual(
        expect.objectContaining({ statusCode: 429, code: "RATE_LIMITED", retryAfter: 5 })
      );
    });
  });
});
