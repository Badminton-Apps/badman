import { JobLike, jobRequestId, RunInJobContext } from "@badman/backend-logging";
import { Process, ProcessOptions } from "@nestjs/bull";
import * as Sentry from "@sentry/nestjs";

function processDecorator(nameOrOptions?: string | ProcessOptions): MethodDecorator {
  if (typeof nameOrOptions === "string") return Process(nameOrOptions);
  return nameOrOptions ? Process(nameOrOptions) : Process();
}

/** Runs the handler in its own Sentry scope, tagged with the job's request id. */
function TagSentryScope(): MethodDecorator {
  return (_target, _propertyKey, descriptor: PropertyDescriptor) => {
    const original = descriptor.value as (...args: unknown[]) => unknown;
    const wrapped = function (this: unknown, ...args: unknown[]) {
      return Sentry.withIsolationScope((scope) => {
        scope.setTag("request_id", jobRequestId(args[0] as JobLike | undefined));
        return original.apply(this, args);
      });
    };
    Object.defineProperty(wrapped, "name", { value: original.name });
    descriptor.value = wrapped;
    return descriptor;
  };
}

/**
 * `@Process` for a Bull job handler that carries a request id (BAD-473): every log line of the
 * job and every Sentry event it sends gets the same id. The wrappers replace the method, so they
 * run before `@Process` stores its metadata on the method Nest will call.
 */
export function ProcessJob(nameOrOptions?: string | ProcessOptions): MethodDecorator {
  return (target, propertyKey, descriptor) => {
    RunInJobContext()(target, propertyKey, descriptor);
    TagSentryScope()(target, propertyKey, descriptor);
    return processDecorator(nameOrOptions)(target, propertyKey, descriptor);
  };
}
