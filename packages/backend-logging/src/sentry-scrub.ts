/** The parts of a Sentry event that can carry personal data. */
export interface ScrubbableEvent {
  user?: { id?: string | number };
  request?: {
    url?: string;
    query_string?: unknown;
    data?: unknown;
    cookies?: unknown;
    headers?: Record<string, string>;
  };
}

/** Request headers worth keeping on an event; everything else (tokens, cookies, IPs) goes. */
const KEPT_HEADERS = new Set([
  "content-type",
  "user-agent",
  "x-request-id",
  "apollo-require-preflight",
]);

/**
 * Removes personal data from a Sentry event before it is sent (spec 041, FR-037): only the player
 * id stays on the user, and request bodies (GraphQL variables), query strings, cookies and headers
 * other than a few technical ones are dropped. Use it as `beforeSend` next to
 * `sendDefaultPii: false`.
 */
export function scrubSentryEvent<E extends ScrubbableEvent>(event: E): E {
  if (event.user) {
    event.user = event.user.id === undefined ? {} : { id: event.user.id };
  }
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (event.request.url) event.request.url = withoutQuery(event.request.url);
    if (event.request.headers) {
      event.request.headers = Object.fromEntries(
        Object.entries(event.request.headers).filter(([name]) =>
          KEPT_HEADERS.has(name.toLowerCase())
        )
      );
    }
  }
  return event;
}

/** The parts of a Sentry breadcrumb that can carry personal data. */
export interface ScrubbableBreadcrumb {
  category?: string;
  data?: { url?: unknown; "http.query"?: unknown; "http.fragment"?: unknown };
}

function withoutQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

/**
 * Removes personal data from a breadcrumb (spec 041, FR-037): log lines can name people, so they
 * are dropped, and outgoing http calls lose their query string. Use it as `beforeBreadcrumb`.
 */
export function scrubSentryBreadcrumb<B extends ScrubbableBreadcrumb>(breadcrumb: B): B | null {
  if (breadcrumb.category === "console") return null;
  if (breadcrumb.category === "http" && breadcrumb.data) {
    delete breadcrumb.data["http.query"];
    delete breadcrumb.data["http.fragment"];
    if (typeof breadcrumb.data.url === "string") {
      breadcrumb.data.url = withoutQuery(breadcrumb.data.url);
    }
  }
  return breadcrumb;
}
