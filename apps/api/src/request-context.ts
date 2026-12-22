import { REQUEST_ID_HEADER, RequestContext } from "@badman/backend-logging";
import * as Sentry from "@sentry/nestjs";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AsyncResource } from "node:async_hooks";

/** Tags Sentry events of the current request (Sentry forks a scope per incoming request). */
const tagSentryScope = (requestId: string) =>
  Sentry.getIsolationScope().setTag("request_id", requestId);

/**
 * Gives every request an id (spec 041, FR-036): the incoming `x-request-id` when it is well
 * formed, otherwise a new UUID. The id is sent back in the `x-request-id` response header, tagged
 * on Sentry events, and available through `RequestContext` to the logger, error responses and
 * audit entries.
 *
 * The context starts in `onRequest`. Fastify parses the body in callbacks of the request stream,
 * which would lose it, so `preValidation` resumes the context before the handler runs (the same
 * approach as `@fastify/request-context`).
 */
export function registerRequestContext(
  fastify: FastifyInstance,
  tag: (requestId: string) => void = tagSentryScope
) {
  const contexts = new WeakMap<FastifyRequest, AsyncResource>();

  fastify.addHook("onRequest", (request, reply, done) => {
    const requestId = RequestContext.resolveRequestId(request.headers[REQUEST_ID_HEADER]);
    reply.header(REQUEST_ID_HEADER, requestId);
    tag(requestId);
    RequestContext.run(requestId, () => {
      contexts.set(request, new AsyncResource("badman-request-context"));
      done();
    });
  });

  fastify.addHook("preValidation", (request, _reply, done) => {
    const context = contexts.get(request);
    if (context) {
      context.runInAsyncScope(done, request.raw);
    } else {
      done();
    }
  });
}
