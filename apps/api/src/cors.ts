type OriginCallback = (error: Error | null, allow?: boolean) => void;

/** The origin of a URL as browsers send it, or `undefined` when it is not a URL. */
const originOf = (value: string): string | undefined => {
  try {
    const origin = new URL(value.trim()).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
};

/**
 * The origins in `CORS_ORIGINS` (comma separated); empty when it is not set. The config
 * schema refuses an entry that is not exactly an origin, so nothing is skipped at runtime.
 */
export function parseCorsOrigins(configured: string | undefined | null): string[] {
  return (configured ?? "")
    .split(",")
    .map(originOf)
    .filter((origin): origin is string => origin !== undefined);
}

/**
 * Which browser origins may call the API (BAD-470). With `CORS_ORIGINS` set, only those
 * origins; without it, every origin, as before, so an environment keeps working until its
 * origins are configured. A request without an `Origin` header (a server, a script) is not
 * a cross-origin browser request and is always answered.
 */
export function corsOriginCheck(configured: string | undefined | null) {
  const allowed = parseCorsOrigins(configured);
  return (origin: string | undefined, callback: OriginCallback) => {
    if (allowed.length === 0 || !origin) {
      callback(null, true);
      return;
    }
    const requested = originOf(origin);
    callback(null, requested !== undefined && allowed.includes(requested));
  };
}

/**
 * The API's CORS settings. Browsers may read `x-request-id`, so the frontend can show the id
 * of a failed request (BAD-473), and `retry-after` of a rate-limited one (BAD-487).
 */
export function corsOptions(configured: string | undefined | null) {
  return {
    origin: corsOriginCheck(configured),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    credentials: true,
    optionsSuccessStatus: 200,
    exposedHeaders: ["x-request-id", "retry-after"],
  };
}
