type OriginCallback = (error: Error | null, allow?: boolean) => void;

const normalise = (origin: string) => origin.trim().replace(/\/+$/, "").toLowerCase();

/** The origins in `CORS_ORIGINS` (comma separated); empty when it is not set. */
export function parseCorsOrigins(configured: string | undefined | null): string[] {
  return (configured ?? "")
    .split(",")
    .map(normalise)
    .filter((origin) => origin.length > 0);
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
    callback(null, allowed.includes(normalise(origin)));
  };
}
