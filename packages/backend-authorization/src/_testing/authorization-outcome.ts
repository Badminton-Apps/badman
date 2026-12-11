import { ExecutionContext, ForbiddenException, Type, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { POLICY_META_KEY } from "../decorators/authorize.decorator";
import { PolicyGuard } from "../guards/policy.guard";
import { AUTH_PAYLOAD_KEY, loginSub } from "../utils/login-sub";

export type AuthorizationOutcome = "allowed" | "UNAUTHENTICATED" | "PERMISSION_DENIED";

export interface AuthorizationCall {
  /** The request user (a player); leave out for an anonymous caller. */
  user?: unknown;
  /**
   * Auth0 subject of a valid token whose login has no player. A `user` with a
   * `sub` gets its own payload, as `PermGuard` sets both.
   */
  login?: string;
  /** GraphQL args, or for REST `{ params, query, body }`. */
  args?: unknown;
  /** Check a REST handler instead of a GraphQL resolver. */
  http?: boolean;
}

/** A player as `PermGuard` puts it on the request, holding these permissions. */
export function testPlayer(permissions: string[], id = "test-player") {
  return {
    id,
    sub: `auth0|${id}`,
    hasAnyPermission: async (required: string[]) => required.some((p) => permissions.includes(p)),
  };
}

/**
 * Runs `PolicyGuard` against the marker of `target.prototype[method]`, the way
 * Nest does before the handler runs, and returns its decision. Resolver and
 * controller tests use it to prove which callers the declaration refuses; that
 * the guard is registered globally is pinned in authorization.module.spec.ts.
 * The codes are the ones `formatError` and the REST filter return. A handler
 * without a marker throws, so a test cannot pass on a forgotten declaration.
 */
export async function authorizationOutcome<T>(
  target: Type<T>,
  method: keyof T & string,
  { user, login, args = {}, http = false }: AuthorizationCall
): Promise<AuthorizationOutcome> {
  const handler = target.prototype[method];
  const reflector = new Reflector();
  if (!reflector.getAllAndOverride(POLICY_META_KEY, [handler, target])) {
    throw new Error(`${target.name}.${method} has no authorization marker`);
  }
  const sub = login ?? loginSub(user);
  const request: Record<string, unknown> = { user, [AUTH_PAYLOAD_KEY]: sub ? { sub } : undefined };
  if (http) {
    const rest = args as { params?: unknown; query?: unknown; body?: unknown };
    Object.assign(request, { params: rest.params ?? {}, query: rest.query ?? {}, body: rest.body });
  }
  const callArgs = http ? [request, {}] : [undefined, args, { req: request }, {}];
  const context = {
    getType: () => (http ? "http" : "graphql"),
    getHandler: () => handler,
    getClass: () => target,
    getArgs: () => callArgs,
    getArgByIndex: (index: number) => callArgs[index],
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext;

  try {
    await new PolicyGuard(reflector).canActivate(context);
    return "allowed";
  } catch (error) {
    if (error instanceof UnauthorizedException) return "UNAUTHENTICATED";
    if (error instanceof ForbiddenException) return "PERMISSION_DENIED";
    throw error;
  }
}
