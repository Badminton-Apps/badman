import { scrubSentryBreadcrumb, scrubSentryEvent } from "./sentry-scrub";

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
