/**
 * Request property where `PermGuard` puts the payload of a validated token.
 * `request.user` only ever holds a player; a login without a player has just
 * this payload (BAD-471).
 */
export const AUTH_PAYLOAD_KEY = "authPayload";

/** The Auth0 subject of a validated token payload. */
export function loginSub(payload: unknown): string | undefined {
  const sub = (payload as { sub?: unknown } | undefined)?.sub;
  return typeof sub === "string" && sub.length > 0 ? sub : undefined;
}
