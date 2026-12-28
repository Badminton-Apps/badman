import {
  initSentry,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  scrubSentrySpan,
  scrubSql,
  sentryOptions,
} from "./sentry-scrub";

describe("scrubSentryEvent (BAD-473)", () => {
  it("keeps only the player id on the user", () => {
    const event = scrubSentryEvent({
      user: {
        id: "player-1",
        email: "someone@example.com",
        username: "Someone",
        ip_address: "1.2.3.4",
      },
    });
    expect(event.user).toEqual({ id: "player-1" });
  });

  it("drops a user without an id", () => {
    expect(scrubSentryEvent({ user: { ip_address: "1.2.3.4" } }).user).toEqual({});
  });

  it("drops request bodies, cookies and personal headers", () => {
    const event = scrubSentryEvent({
      request: {
        url: "https://api.example/graphql",
        method: "POST",
        data: { variables: { email: "someone@example.com" } },
        cookies: { session: "x" },
        headers: {
          Authorization: "Bearer token",
          cookie: "session=x",
          "x-forwarded-for": "1.2.3.4",
          "Content-Type": "application/json",
          "user-agent": "browser",
          "x-request-id": "req-1",
        },
      },
    });

    expect(event.request).toEqual({
      url: "https://api.example/graphql",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "user-agent": "browser",
        "x-request-id": "req-1",
      },
    });
  });

  it("leaves an event without user or request alone", () => {
    expect(scrubSentryEvent({ message: "hello" } as { message: string })).toEqual({
      message: "hello",
    });
  });
});

describe("query strings (BAD-473)", () => {
  it("drops the query string of the request", () => {
    const event = scrubSentryEvent({
      request: {
        url: "https://api.example/api/v1/calendar?email=someone@example.com",
        query_string: "email=someone@example.com",
      },
    });
    expect(event.request).toEqual({ url: "https://api.example/api/v1/calendar" });
  });
});

describe("scrubSentryBreadcrumb (BAD-473)", () => {
  it("drops log line breadcrumbs, which can name people", () => {
    expect(scrubSentryBreadcrumb({ category: "console", message: "Linked Someone" })).toBeNull();
  });

  it("keeps http breadcrumbs without their query string", () => {
    expect(
      scrubSentryBreadcrumb({
        category: "http",
        data: { url: "https://visual.example/players?name=Someone", "http.query": "?name=Someone" },
      })
    ).toEqual({ category: "http", data: { url: "https://visual.example/players" } });
  });

  it("keeps other breadcrumbs as they are", () => {
    const breadcrumb = { category: "sentry.transaction", message: "abc" };
    expect(scrubSentryBreadcrumb(breadcrumb)).toBe(breadcrumb);
  });
});

describe("scrubSql (BAD-473)", () => {
  it("replaces string literals, keeping the query shape", () => {
    expect(
      scrubSql(
        `SELECT "id" FROM "Players" WHERE "email" = 'some''one@example.com' AND "lastName" = 'One'`
      )
    ).toBe(`SELECT "id" FROM "Players" WHERE "email" = ? AND "lastName" = ?`);
  });

  it("replaces numeric literals but not identifiers or bind parameters", () => {
    expect(
      scrubSql(
        `SELECT "t1"."id" FROM "Teams" AS "t1" WHERE "season" = 2026 AND "memberId" IN (50012345, -3.5) AND "x" = $1`
      )
    ).toBe(
      `SELECT "t1"."id" FROM "Teams" AS "t1" WHERE "season" = ? AND "memberId" IN (?, ?) AND "x" = $1`
    );
  });
});

describe("scrubSentrySpan (BAD-473)", () => {
  const span = (op: string, description: string, data: Record<string, unknown>) => ({
    span_id: "s",
    trace_id: "t",
    start_timestamp: 0,
    op,
    description,
    data,
  });

  it("removes the values from database statements", () => {
    const scrubbed = scrubSentrySpan(
      span("db", `SELECT * FROM "Players" WHERE "email" = 'a@b.c'`, {
        "db.statement": `SELECT * FROM "Players" WHERE "email" = 'a@b.c'`,
        "db.query.text": `SELECT * FROM "Players" WHERE "id" = 7`,
        "db.system": "postgresql",
      })
    );
    expect(scrubbed.description).toBe(`SELECT * FROM "Players" WHERE "email" = ?`);
    expect(scrubbed.data).toEqual({
      "db.statement": `SELECT * FROM "Players" WHERE "email" = ?`,
      "db.query.text": `SELECT * FROM "Players" WHERE "id" = ?`,
      "db.system": "postgresql",
    });
  });

  it("removes query strings from http spans", () => {
    const scrubbed = scrubSentrySpan(
      span("http.client", "GET https://visual.example/players?name=Someone", {
        "http.target": "/players?name=Someone",
        "url.full": "https://visual.example/players?name=Someone#x",
        "http.url": "https://visual.example/players?name=Someone",
        "url.query": "name=Someone",
        "http.query": "?name=Someone",
        "http.method": "GET",
      })
    );
    expect(scrubbed.description).toBe("GET https://visual.example/players");
    expect(scrubbed.data).toEqual({
      "http.target": "/players",
      "url.full": "https://visual.example/players",
      "http.url": "https://visual.example/players",
      "http.method": "GET",
    });
  });

  it("leaves other spans alone", () => {
    const other = span("function.nestjs", "PlayersResolver.player", { a: 1 });
    expect(scrubSentrySpan({ ...other, data: { ...other.data } })).toEqual(other);
  });

  it("scrubs the root span of a transaction event", () => {
    const event = scrubSentryEvent({
      contexts: { trace: { data: { "http.target": "/api/v1/calendar?email=a@b.c" } } },
    });
    expect(event.contexts?.trace?.data).toEqual({ "http.target": "/api/v1/calendar" });
  });
});

describe("sentryOptions (BAD-473)", () => {
  const options = sentryOptions({
    SENTRY_DSN: "https://key@sentry.example/1",
    NODE_ENV: "production",
  });

  it("sends no default personal data", () => {
    expect(options.sendDefaultPii).toBe(false);
  });

  it("scrubs events, transactions, breadcrumbs and spans", () => {
    const event = options.beforeSend?.(
      {
        user: { id: "player-1", email: "someone@example.com" },
        request: {
          data: { variables: { email: "someone@example.com" } },
          headers: { authorization: "Bearer x" },
        },
      } as never,
      {}
    );
    expect(event).toEqual({ user: { id: "player-1" }, request: { headers: {} } });
    expect(
      options.beforeBreadcrumb?.({ category: "console", message: "Linked Someone" })
    ).toBeNull();
    expect(
      options.beforeSendSpan?.({
        span_id: "s",
        trace_id: "t",
        start_timestamp: 0,
        op: "db",
        description: "SELECT 'x'",
        data: {},
      }).description
    ).toBe("SELECT ?");
    expect(options.beforeSendTransaction).toBeDefined();
  });

  describe("Puppeteer's internal timeouts (BAD-515)", () => {
    const timeoutEvent = (value: string, mechanismType: string) => ({
      exception: {
        values: [{ type: "ProtocolError", value, mechanism: { type: mechanismType } }],
      },
    });
    const send = (event: ReturnType<typeof timeoutEvent>) =>
      options.beforeSend?.(event as never, {});
    const hint = "Increase the 'protocolTimeout' setting in launch/connect calls";
    const UNHANDLED = "auto.node.onunhandledrejection";

    it.each(["Network.enable", "Page.addScriptToEvaluateOnNewDocument"])(
      "drops an unhandled %s timeout",
      (call) => {
        expect(send(timeoutEvent(`${call} timed out. ${hint}`, UNHANDLED))).toBeNull();
      }
    );

    it("keeps the same timeout when it made a job fail", () => {
      const event = timeoutEvent(`Network.enable timed out. ${hint}`, "generic");
      expect(send(event)).toBe(event);
    });

    it("keeps other unhandled rejections", () => {
      const event = timeoutEvent(`Page.navigate timed out. ${hint}`, UNHANDLED);
      expect(send(event)).toBe(event);
    });
  });

  it("is only enabled in production", () => {
    expect(sentryOptions({ SENTRY_DSN: "x", NODE_ENV: "staging" }).enabled).toBe(false);
  });

  it("traces only at the rate the app passes", () => {
    expect(options.tracesSampleRate).toBeUndefined();
    expect(sentryOptions({}, { tracesSampleRate: 0.1 }).tracesSampleRate).toBe(0.1);
  });
});

describe("initSentry (BAD-473)", () => {
  it("starts Sentry with the shared options when a DSN is set", () => {
    const init = jest.fn();
    expect(
      initSentry({ SENTRY_DSN: "https://key@sentry.example/1" }, { tracesSampleRate: 0.2 }, init)
    ).toBe(true);
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: "https://key@sentry.example/1",
        tracesSampleRate: 0.2,
        sendDefaultPii: false,
      })
    );
  });

  it("does nothing without a DSN", () => {
    const init = jest.fn();
    expect(initSentry({}, {}, init)).toBe(false);
    expect(init).not.toHaveBeenCalled();
  });
});
