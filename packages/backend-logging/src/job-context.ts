import { RequestContext } from "./request-context";

/** The parts of a Bull job the job context reads. */
export interface JobLike {
  id?: string | number;
  queue?: { name?: string };
  data?: unknown;
}

/**
 * The request id of a queue job, `<queue>:<job id>` (spec 041, FR-036). Run the handler with it
 * through `@ProcessJob` from `@badman/backend-queue`.
 */
export function jobRequestId(job: JobLike | undefined): string {
  const queue = job?.queue?.name ?? "job";
  const id = job?.id ?? "unknown";
  return RequestContext.resolveRequestId(`${queue}:${id}`);
}
