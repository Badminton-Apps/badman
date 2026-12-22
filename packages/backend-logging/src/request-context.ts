import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/** What every log line and Sentry event of one request or job can be tied to. */
export interface RequestContextStore {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

/**
 * An id a client or an upstream service sent us is only reused when it is short and plain, so a
 * header cannot inject text into log lines. Anything else gets a fresh id.
 */
const WELL_FORMED_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export const REQUEST_ID_HEADER = "x-request-id";

/**
 * Carries the id of the current API request or queue job through every async call it makes, so
 * the logger, Sentry, error responses and audit entries can name it (spec 041, FR-036).
 */
export const RequestContext = {
  /** Runs `fn` with `requestId` as the current id. */
  run<T>(requestId: string, fn: () => T): T {
    return storage.run({ requestId }, fn);
  },

  /** The current request or job id, or `undefined` outside one (startup, cron timers). */
  currentRequestId(): string | undefined {
    return storage.getStore()?.requestId;
  },

  /** The incoming id when it is well formed, otherwise a new UUID. */
  resolveRequestId(incoming: unknown): string {
    const value = Array.isArray(incoming) ? incoming[0] : incoming;
    if (typeof value === "string" && WELL_FORMED_REQUEST_ID.test(value)) {
      return value;
    }
    return randomUUID();
  },
};
