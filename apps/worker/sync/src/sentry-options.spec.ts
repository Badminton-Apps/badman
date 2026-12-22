import { sentryOptions } from "./sentry-options";

describe("Sentry options (BAD-473)", () => {
  const options = sentryOptions({
    SENTRY_DSN: "https://key@sentry.example/1",
    NODE_ENV: "production",
  });

  it("sends no default personal data", () => {
    expect(options.sendDefaultPii).toBe(false);
  });

  it("scrubs personal data from events before they are sent", () => {
    const event = options.beforeSend?.(
      {
        user: { id: "player-1", email: "someone@example.com" },
        request: {
          data: { variables: { email: "someone@example.com" } },
          headers: { authorization: "Bearer x" },
        },
      },
      {}
    );
    expect(event).toEqual({ user: { id: "player-1" }, request: { headers: {} } });
  });

  it("drops log line breadcrumbs", () => {
    expect(
      options.beforeBreadcrumb?.({ category: "console", message: "Linked Someone" })
    ).toBeNull();
  });

  it("is only enabled in production", () => {
    expect(sentryOptions({ SENTRY_DSN: "x", NODE_ENV: "staging" }).enabled).toBe(false);
  });
});
