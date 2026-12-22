import { ErrorCode } from "@badman/backend-graphql";
import { RequestContext } from "@badman/backend-logging";
import rateLimit, { normalizeIP, type RateLimitPluginOptions } from "@fastify/rate-limit";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { FastifyInstance, FastifyRequest } from "fastify";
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

export interface RateLimitSettings {
  max: number;
  windowMs: number;
  frontendMax: number;
  /** Unset: no request is recognised as the frontend server. */
  frontendKey?: string;
}

type Setting = number | string | undefined | null;

const asPositiveInteger = (value: Setting): number | undefined => {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

export function rateLimitSettings(config: {
  RATE_LIMIT_MAX?: Setting;
  RATE_LIMIT_WINDOW_MS?: Setting;
  RATE_LIMIT_FRONTEND_MAX?: Setting;
  RATE_LIMIT_FRONTEND_KEY?: string | null;
}): RateLimitSettings {
  const frontendKey = config.RATE_LIMIT_FRONTEND_KEY?.trim();
  return {
    max: asPositiveInteger(config.RATE_LIMIT_MAX) ?? DEFAULT_RATE_LIMIT_MAX,
    windowMs: asPositiveInteger(config.RATE_LIMIT_WINDOW_MS) ?? DEFAULT_RATE_LIMIT_WINDOW_MS,
    frontendMax:
      asPositiveInteger(config.RATE_LIMIT_FRONTEND_MAX) ?? DEFAULT_RATE_LIMIT_FRONTEND_MAX,
    ...(frontendKey ? { frontendKey } : {}),
  };
}

/**
 * How many proxies in front of the API are trusted to report the client IP in
 * `X-Forwarded-For`, counted from the API. Staging and production run behind
 * Render's proxy (1 unless `TRUST_PROXY_HOPS` says otherwise); elsewhere the
 * header is ignored, so nobody can pick their own IP.
 */
export function trustProxyHops(env: string | undefined, configured: Setting): number {
  const parsed =
    typeof configured === "string" && configured.trim() !== "" ? Number(configured) : configured;
  if (typeof parsed === "number" && Number.isInteger(parsed) && parsed >= 0) return parsed;
  return env === "production" || env === "staging" ? 1 : 0;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Compares in constant time, so the key cannot be guessed one character at a time. */
export function isFrontendKey(sent: unknown, frontendKey: string | undefined): boolean {
  if (!frontendKey || typeof sent !== "string" || sent.length === 0) return false;
  return timingSafeEqual(digest(sent), digest(frontendKey));
}

const pathOf = (url: string) => url.split("?")[0] ?? url;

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
    allowList: (request) => isUnlimited(request),
  };
}

/** Lets a plugin add hooks to the instance it is registered on (what `fastify-plugin` does). */
const unencapsulated = <T extends object>(plugin: T): T =>
  Object.assign(plugin, { [Symbol.for("skip-override")]: true });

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
  loginSubOf: (headers: FastifyRequest["headers"]) => Promise<string | undefined>
): Promise<void> {
  await app.register(rateLimit as never, rateLimitOptions(settings, loginSubOf) as never);
  await app.register(
    unencapsulated(async (fastify: FastifyInstance) => {
      const check = fastify.createRateLimit();
      fastify.addHook("onRequest", async (request, reply) => {
        const limit = await check(request);
        // An allow-listed request comes back without counts.
        if (limit.isAllowed || !("isExceeded" in limit)) return;

        reply.header("x-ratelimit-limit", limit.max);
        reply.header("x-ratelimit-remaining", limit.remaining);
        reply.header("x-ratelimit-reset", limit.ttlInSeconds);
        if (!limit.isExceeded) return;

        const retryAfter = Math.max(1, limit.ttlInSeconds);
        reply.header("retry-after", retryAfter);
        return reply.code(429).send(rateLimitedBody(request.url, retryAfter));
      });
    }) as never
  );
}
