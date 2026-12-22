import { JobLike, jobRequestId, RequestContext } from "@badman/backend-logging";
import { Process, ProcessOptions } from "@nestjs/bull";
import * as Sentry from "@sentry/nestjs";

function processDecorator(nameOrOptions?: string | ProcessOptions): MethodDecorator {
  if (typeof nameOrOptions === "string") return Process(nameOrOptions);
  return nameOrOptions ? Process(nameOrOptions) : Process();
}

/**
 * Replaces the handler with one that runs it under the job's request id: in the request context
 * (every log line) and in its own Sentry scope tagged `request_id`. Keeps the name and arity,
 * since Bull passes a `done` callback to a handler that declares one.
 */
function runInJobContext(descriptor: PropertyDescriptor) {
  const original = descriptor.value as (...args: unknown[]) => unknown;
  const wrapped = function (this: unknown, ...args: unknown[]) {
    const requestId = jobRequestId(args[0] as JobLike | undefined);
    return RequestContext.run(requestId, () =>
      Sentry.withIsolationScope((scope) => {
        scope.setTag("request_id", requestId);
        return original.apply(this, args);
      })
    );
  };
  Object.defineProperty(wrapped, "name", { value: original.name });
  Object.defineProperty(wrapped, "length", { value: original.length });
  descriptor.value = wrapped;
}

/**
 * `@Process` for a Bull job handler that carries a request id (spec 041, FR-036): every log line
 * of the job and every Sentry event it sends gets `<queue>:<job id>`. The wrapper replaces the
 * method first, so `@Process` stores its metadata on the method Nest will call.
 */
export function ProcessJob(nameOrOptions?: string | ProcessOptions): MethodDecorator {
  return (target, propertyKey, descriptor) => {
    runInJobContext(descriptor);
    return processDecorator(nameOrOptions)(target, propertyKey, descriptor);
  };
}
