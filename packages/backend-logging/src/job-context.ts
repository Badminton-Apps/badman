import { RequestContext } from "./request-context";

/** The parts of a Bull job the job context reads. */
export interface JobLike {
  id?: string | number;
  data?: unknown;
  queue?: { name?: string };
}

/**
 * The request id of a queue job: the id of the API request that queued it when the job data
 * carries one (`data.requestId`), otherwise `<queue>:<job id>`.
 */
export function jobRequestId(job: JobLike | undefined): string {
  const data = job?.data;
  if (data && typeof data === "object" && "requestId" in data) {
    const fromData = (data as { requestId?: unknown }).requestId;
    if (typeof fromData === "string" && RequestContext.resolveRequestId(fromData) === fromData) {
      return fromData;
    }
  }
  const queue = job?.queue?.name ?? "job";
  const id = job?.id ?? "unknown";
  return RequestContext.resolveRequestId(`${queue}:${id}`);
}

/**
 * Runs a Bull handler inside a request context named after its job, so every log line of the job
 * carries the same id. It replaces the method, so metadata set on the old method is lost: use
 * `@ProcessJob` from `@badman/backend-queue`, which applies this first and `@Process` after.
 */
export function RunInJobContext(): MethodDecorator {
  return (target, propertyKey, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as (...args: unknown[]) => unknown;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      return RequestContext.run(jobRequestId(args[0] as JobLike | undefined), () =>
        original.apply(this, args)
      );
    };
    Object.defineProperty(wrapped, "name", { value: original.name });
    descriptor.value = wrapped;
    return descriptor;
  };
}
