// Only light imports here: instrument.ts loads this before Sentry can instrument other modules.
import * as Sentry from "@sentry/nestjs";
import type { ErrorEvent, NodeOptions } from "@sentry/nestjs";

/** The parts of a Sentry event that can carry personal data. */
export interface ScrubbableEvent {
  user?: { id?: string | number };
  /** A transaction's root span keeps its attributes here. */
  contexts?: { trace?: { data?: Record<string, unknown> } };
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

/** A url without its query string and fragment, which can carry names and emails. */
function withoutQuery(url: string): string {
  const end = url.search(/[?#]/);
  return end === -1 ? url : url.slice(0, end);
}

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
  const rootData = event.contexts?.trace?.data;
  if (rootData) scrubSpanData(rootData);
  return event;
}

/** The parts of a Sentry breadcrumb that can carry personal data. */
export interface ScrubbableBreadcrumb {
  category?: string;
  data?: { url?: unknown; "http.query"?: unknown; "http.fragment"?: unknown };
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

/**
 * A SQL statement without its values: string literals and numeric literals become `?`, so the
 * shape of the query stays readable while names, emails and ids go. Identifiers and bind
 * parameters (`$1`) stay.
 */
export function scrubSql(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'/g, "?").replace(/(?<![\w$."])-?\d+(?:\.\d+)?(?![\w."])/g, "?");
}

const SQL_ATTRIBUTES = ["db.statement", "db.query.text"];
const URL_ATTRIBUTES = ["http.target", "url.full", "http.url", "url.path"];
const QUERY_ATTRIBUTES = ["url.query", "http.query", "http.fragment", "url.fragment"];

function scrubSpanData(data: Record<string, unknown>) {
  for (const key of SQL_ATTRIBUTES) {
    if (typeof data[key] === "string") data[key] = scrubSql(data[key] as string);
  }
  for (const key of URL_ATTRIBUTES) {
    if (typeof data[key] === "string") data[key] = withoutQuery(data[key] as string);
  }
  for (const key of QUERY_ATTRIBUTES) delete data[key];
}

/** The parts of a Sentry span that can carry personal data. */
export interface ScrubbableSpan {
  op?: string;
  description?: string;
  data: Record<string, unknown>;
}

/**
 * Removes personal data from a span (spec 041, FR-037): database statements keep their shape
 * without their values, and urls lose their query string. Use it as `beforeSendSpan`.
 */
export function scrubSentrySpan<S extends ScrubbableSpan>(span: S): S {
  scrubSpanData(span.data);
  if (span.description && span.op?.startsWith("db")) {
    span.description = scrubSql(span.description);
  } else if (span.description && span.op?.startsWith("http")) {
    span.description = withoutQuery(span.description);
  }
  return span;
}

/**
 * Calls Puppeteer makes in the background when it opens a page, without anyone waiting for them.
 * `createProtocolTimeoutGuard` in backend-pupeteer logs the same timeouts.
 */
const PUPPETEER_BACKGROUND_TIMEOUT =
  /^(Network\.enable|Page\.addScriptToEvaluateOnNewDocument) timed out/;

/**
 * Whether the event is one of Puppeteer's own background calls timing out (BAD-515). Only as an
 * unhandled rejection: the same timeout can also make a job fail, and that must be reported.
 */
function isPuppeteerBackgroundTimeout(event: ErrorEvent): boolean {
  return (event.exception?.values ?? []).some(
    ({ value, mechanism }) =>
      mechanism?.type === "auto.node.onunhandledrejection" &&
      PUPPETEER_BACKGROUND_TIMEOUT.test(value ?? "")
  );
}

/** What differs between the apps that report to Sentry. */
export interface SentryAppOptions {
  /** Share of requests traced; no tracing without it. */
  tracesSampleRate?: number;
}

/** Sentry for the API and the workers: ids only, never personal data (spec 041, FR-037). */
export function sentryOptions(
  env: NodeJS.ProcessEnv,
  { tracesSampleRate }: SentryAppOptions = {}
): NodeOptions {
  return {
    dsn: env["SENTRY_DSN"],
    environment: env["NODE_ENV"] ?? "development",
    sendDefaultPii: false,
    enabled: env["NODE_ENV"] === "production",
    ...(tracesSampleRate === undefined ? {} : { tracesSampleRate }),
    ignoreErrors: ["ERR_STREAM_PREMATURE_CLOSE", "Premature close", "FST_ERR_REQ_ABORTED"],
    beforeSend: (event) => (isPuppeteerBackgroundTimeout(event) ? null : scrubSentryEvent(event)),
    beforeSendTransaction: (event) => scrubSentryEvent(event),
    beforeSendSpan: (span) => scrubSentrySpan(span),
    beforeBreadcrumb: (breadcrumb) => scrubSentryBreadcrumb(breadcrumb),
  };
}

/**
 * Starts Sentry when `SENTRY_DSN` is set. Call it from an app's `instrument.ts`, which `main.ts`
 * imports first. Returns whether Sentry was started.
 */
export function initSentry(
  env: NodeJS.ProcessEnv,
  app: SentryAppOptions = {},
  init: (options: NodeOptions) => unknown = Sentry.init
): boolean {
  if (!env["SENTRY_DSN"]) return false;
  init(sentryOptions(env, app));
  return true;
}
