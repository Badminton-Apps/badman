import { ErrorCode } from "@badman/backend-graphql";
import { RequestContext } from "@badman/backend-logging";
import { integerSetting, isDeployedEnvironment } from "@badman/utils";
import rateLimit, { normalizeIP, type RateLimitPluginOptions } from "@fastify/rate-limit";
import { Logger } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { FastifyInstance, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Rate limit per caller on every route, GraphQL and REST (BAD-487).
 *
 * A caller is, in this order:
 * - a login, when the request carries a valid token: its requests count together
 *   from any IP, and people behind one IP (a club hall) do not share a bucket;
 * - the frontend server, for its server-side requests without a login, when it
 *   sends the shared key: they all come from its IP, so they get a bigger bucket;
 * - otherwise the client IP, as the proxy in front of the API reports it.
 *
 * `RATE_LIMIT_MODE` decides what happens over the limit: `log` (the default)
 * only warns, `enforce` answers 429, `off` does not count at all.
 */

export const DEFAULT_RATE_LIMIT_MAX = 300;
export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_RATE_LIMIT_FRONTEND_MAX = 3_000;

/** Header carrying the frontend server's shared key (`RATE_LIMIT_FRONTEND_KEY`). */
export const FRONTEND_KEY_HEADER = "x-badman-frontend-key";
export const FRONTEND_BUCKET = "frontend";

/**
 * Routes without a limit: the health checks, which the hosting platform polls,
 * and the callback of the CP export run, which checks its own secret.
 */
export const UNLIMITED_PATHS: readonly string[] = [
  "/api/health",
  "/api/health/ping",
  "/api/v1/cp/webhook",
];

/** Apollo serves GraphQL outside the `api` prefix. */
const GRAPHQL_PATH = "/graphql";

export const RATE_LIMIT_MODES = ["off", "log", "enforce"] as const;
export type RateLimitMode = (typeof RATE_LIMIT_MODES)[number];
export const DEFAULT_RATE_LIMIT_MODE: RateLimitMode = "log";

export interface RateLimitSettings {
  mode: RateLimitMode;
  max: number;
  windowMs: number;
  frontendMax: number;
  /** Unset: no request is recognised as the frontend server. */
  frontendKey?: string;
}

type Setting = number | string | undefined | null;

const modeOf = (value: string | undefined | null): RateLimitMode =>
  RATE_LIMIT_MODES.find((mode) => mode === value?.trim()) ?? DEFAULT_RATE_LIMIT_MODE;

export function rateLimitSettings(config: {
  RATE_LIMIT_MODE?: string | null;
  RATE_LIMIT_MAX?: Setting;
  RATE_LIMIT_WINDOW_MS?: Setting;
  RATE_LIMIT_FRONTEND_MAX?: Setting;
  RATE_LIMIT_FRONTEND_KEY?: string | null;
}): RateLimitSettings {
  const frontendKey = config.RATE_LIMIT_FRONTEND_KEY?.trim();
  return {
    mode: modeOf(config.RATE_LIMIT_MODE),
    max: integerSetting(config.RATE_LIMIT_MAX) ?? DEFAULT_RATE_LIMIT_MAX,
    windowMs: integerSetting(config.RATE_LIMIT_WINDOW_MS) ?? DEFAULT_RATE_LIMIT_WINDOW_MS,
    frontendMax: integerSetting(config.RATE_LIMIT_FRONTEND_MAX) ?? DEFAULT_RATE_LIMIT_FRONTEND_MAX,
    ...(frontendKey ? { frontendKey } : {}),
  };
}

/**
 * How many proxies in front of the API are trusted to report the client IP in
 * `X-Forwarded-For`, counted from the API. Deployed environments default to 1
 * (Render's proxy) until `TRUST_PROXY_HOPS` says otherwise; elsewhere the header
 * is ignored, so nobody can pick their own IP. Read from `process.env` before
 * the app (and its config) exists.
 */
export function trustProxyHops(env: string | undefined, configured: Setting): number {
  return integerSetting(configured, 0) ?? (isDeployedEnvironment(env) ? 1 : 0);
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Compares in constant time, so the key cannot be guessed one character at a time. */
export function isFrontendKey(sent: unknown, frontendKey: string | undefined): boolean {
  if (!frontendKey || typeof sent !== "string" || sent.length === 0) return false;
  return timingSafeEqual(digest(sent), digest(frontendKey));
}

const pathOf = (url: string) => url.split("?")[0] ?? url;

const routeKindOf = (url: string) => (pathOf(url) === GRAPHQL_PATH ? "graphql" : "rest");

/** `login`, `ip` or `frontend`: what a key stands for, without the key itself. */
export const keyTypeOf = (key: string) => (key === FRONTEND_BUCKET ? key : key.split(":")[0]);

/** Health checks, the CP webhook and CORS preflights are never counted. */
export function isUnlimited(request: Pick<FastifyRequest, "method" | "url">): boolean {
  // A CORS preflight is answered before any handler runs.
  if (request.method === "OPTIONS") return true;
  return UNLIMITED_PATHS.includes(pathOf(request.url).replace(/\/+$/, ""));
}

/** The bucket a request counts against. */
export async function callerKey(
  request: Pick<FastifyRequest, "headers" | "ip">,
  settings: Pick<RateLimitSettings, "frontendKey">,
  loginSubOf: (headers: FastifyRequest["headers"]) => Promise<string | undefined>
): Promise<string> {
  const sub = await loginSubOf(request.headers);
  if (sub) return `login:${sub}`;
  if (isFrontendKey(request.headers[FRONTEND_KEY_HEADER], settings.frontendKey)) {
    return FRONTEND_BUCKET;
  }
  // An IPv6 client counts per /64, the block one connection usually holds.
  return `ip:${normalizeIP(request.ip)}`;
}

/**
 * The 429 body, with `RATE_LIMITED`: a GraphQL response on the GraphQL route,
 * the API's usual error body elsewhere. `Retry-After` is sent as a header too,
 * and `x-request-id` as on every response.
 */
export function rateLimitedBody(url: string, retryAfter: number) {
  const message = `Too many requests; try again in ${retryAfter} seconds`;
  if (pathOf(url) === GRAPHQL_PATH) {
    return { errors: [{ message, extensions: { code: ErrorCode.RATE_LIMITED, retryAfter } }] };
  }
  // REST errors carry the request id in the body too (spec 041, contracts/authorization.md).
  const requestId = RequestContext.currentRequestId();
  return {
    statusCode: 429,
    code: ErrorCode.RATE_LIMITED,
    message,
    retryAfter,
    ...(requestId ? { requestId } : {}),
  };
}

export function rateLimitOptions(
  settings: RateLimitSettings,
  loginSubOf: (headers: FastifyRequest["headers"]) => Promise<string | undefined>
): RateLimitPluginOptions {
  return {
    // Applied by the hook in `registerRateLimit`, so every route is covered.
    global: false,
    // Per process; with more than one API instance each counts on its own.
    max: (_request, key) => (key === FRONTEND_BUCKET ? settings.frontendMax : settings.max),
    timeWindow: settings.windowMs,
    keyGenerator: (request) => callerKey(request, settings, loginSubOf),
  };
}

/**
 * Remembers which keys went over their limit in the current window, so each one
 * is logged once per window, with how many requests it made so far.
 */
export class OverLimitTracker {
  private readonly windows = new Map<string, { until: number; over: number }>();

  /** Records one request over the limit; `first` is true once per key per window. */
  record(key: string, ttlMs: number, now = Date.now()): { first: boolean; over: number } {
    const current = this.windows.get(key);
    if (current && current.until > now) {
      current.over += 1;
      return { first: false, over: current.over };
    }
    if (this.windows.size >= 10_000) this.prune(now);
    this.windows.set(key, { until: now + ttlMs, over: 1 });
    return { first: true, over: 1 };
  }

  private prune(now: number) {
    for (const [key, window] of this.windows) {
      if (window.until <= now) this.windows.delete(key);
    }
  }
}

type RateLimitLogger = Pick<Logger, "warn" | "debug">;

/**
 * Registers the rate limit on the API's Fastify instance, as one `onRequest`
 * hook for every route: REST under `/api` and Apollo's `/graphql`. Register it
 * after CORS, so a 429 still carries the CORS headers.
 *
 * The hook answers the 429 itself: Nest's error handler only covers the `/api`
 * prefix, and GraphQL clients expect a GraphQL body.
 */
export async function registerRateLimit(
  app: Pick<NestFastifyApplication, "register">,
  settings: RateLimitSettings,
  loginSubOf: (headers: FastifyRequest["headers"]) => Promise<string | undefined>,
  logger: RateLimitLogger = new Logger("RateLimit")
): Promise<void> {
  await app.register(rateLimit, rateLimitOptions(settings, loginSubOf));
  await app.register(
    fp(async (fastify: FastifyInstance) => {
      const check = fastify.createRateLimit();
      const overLimit = new OverLimitTracker();

      fastify.addHook("onRequest", async (request, reply) => {
        logForwardedFor(request, logger);
        if (settings.mode === "off" || isUnlimited(request)) return;

        const limit = await check(request);
        if (limit.isAllowed || !("isExceeded" in limit)) return;
        const enforce = settings.mode === "enforce";

        if (enforce) {
          reply.header("x-ratelimit-limit", limit.max);
          reply.header("x-ratelimit-remaining", limit.remaining);
          reply.header("x-ratelimit-reset", limit.ttlInSeconds);
        }
        if (!limit.isExceeded) return;

        const { first, over } = overLimit.record(limit.key, limit.ttl);
        if (first) {
          // The key type only: never the key, the IP or the token.
          logger.warn(
            `${keyTypeOf(limit.key)} caller over the rate limit on ${routeKindOf(request.url)}: ` +
              `${limit.max + over} requests in the window, limit ${limit.max}` +
              (enforce ? "; refused until the window ends" : " (log mode: not refused)")
          );
        }
        if (!enforce) return;

        const retryAfter = Math.max(1, limit.ttlInSeconds);
        reply.header("retry-after", retryAfter);
        if (routeKindOf(request.url) === "graphql") {
          // Apollo Client reads the body of an error status only in this media type.
          reply.type("application/graphql-response+json; charset=utf-8");
        }
        return reply.code(429).send(rateLimitedBody(request.url, retryAfter));
      });
    })
  );
}

/**
 * Debug only, to check `TRUST_PROXY_HOPS` on staging: how many entries the
 * forwarded-for chain has and which address was picked as the client.
 */
function logForwardedFor(request: FastifyRequest, logger: RateLimitLogger) {
  const forwarded = request.headers["x-forwarded-for"];
  if (!forwarded) return;
  const entries = (Array.isArray(forwarded) ? forwarded.join(",") : forwarded)
    .split(",")
    .filter((entry) => entry.trim().length > 0).length;
  logger.debug(`x-forwarded-for has ${entries} entries; client address taken: ${request.ip}`);
}
