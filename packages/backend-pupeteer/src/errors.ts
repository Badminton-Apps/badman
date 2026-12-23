/**
 * Thrown when navigation to toernooi.nl (e.g. cookiewall) fails due to
 * network/connection issues (unreachable, timeout, DNS, etc.).
 * Callers can use instanceof to treat this as site unreachable and retry later.
 */
export class ToernooiUnreachableError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown
  ) {
    super(message);
    this.name = "ToernooiUnreachableError";
  }
}

/** The message of a caught error, or `undefined` when it has none. */
export function errorMessage(error: unknown): string | undefined {
  if (error instanceof Error) return error.message;
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : undefined;
}
