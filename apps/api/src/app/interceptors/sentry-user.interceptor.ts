import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from "@nestjs/common";
import { GqlExecutionContext } from "@nestjs/graphql";
import * as Sentry from "@sentry/nestjs";
import { Observable } from "rxjs";

type SetUser = (user: { id: string }) => void;

/** Sets the user on the request's Sentry scope; Sentry forks a scope per incoming request. */
const setRequestUser: SetUser = (user) => Sentry.getIsolationScope().setUser(user);

function requestOf(context: ExecutionContext): { user?: { id?: unknown } } | undefined {
  if (context.getType<string>() === "graphql") {
    return GqlExecutionContext.create(context).getContext()?.req;
  }
  return context.switchToHttp().getRequest();
}

/**
 * Tells Sentry which player made the request, by id only (spec 041, FR-037). Runs after the
 * global `PermGuard`, which puts the player on the request.
 */
@Injectable()
export class SentryUserInterceptor implements NestInterceptor {
  /** Replaceable in tests. */
  setUser: SetUser = setRequestUser;

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const id = requestOf(context)?.user?.id;
    if (typeof id === "string" && id) {
      this.setUser({ id });
    }
    return next.handle();
  }
}
