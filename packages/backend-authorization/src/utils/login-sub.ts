/** The Auth0 subject of a validated token: a linked player or the bare token payload. */
export function loginSub(user: unknown): string | undefined {
  const sub = (user as { sub?: unknown } | undefined)?.sub;
  return typeof sub === "string" && sub.length > 0 ? sub : undefined;
}
