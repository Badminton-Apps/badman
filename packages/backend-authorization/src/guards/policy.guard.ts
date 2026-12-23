import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { GqlContextType, GqlExecutionContext } from "@nestjs/graphql";
import { POLICY_META_KEY, PolicyMeta } from "../decorators/authorize.decorator";
import { PolicyContext, PolicyUser } from "../policies";
import { AUTH_PAYLOAD_KEY, loginSub } from "../utils/login-sub";

/**
 * Request property holding the caches that scope loaders fill, one per
 * operation field (the root field's alias in GraphQL, `http` for REST). A
 * document with several mutations must not check the second one against an
 * entity loaded, and maybe changed, by the first.
 */
export const POLICY_CACHE_KEY = "badmanPolicyCache";

/**
 * Enforces the authorization marker of an operation. Runs after `PermGuard`,
 * which validates the token, puts its payload on the request and, when the
 * login has a player, that player as `request.user`.
 *
 * - No marker: refused (fail closed; the declaration tests make sure none
 *   ships without one). This holds for mutations, REST handlers, queries and
 *   field resolvers alike (BAD-486); field resolvers reach this guard because
 *   the GraphQL module enables guards on them (`fieldResolverEnhancers`).
 * - `@Public`: passes.
 * - `@Authenticated`: needs a valid login, linked to a player or not.
 * - `@LoggedIn`: needs a linked player.
 * - `@Authorize`: needs a linked player for whom one of the policies passes.
 *
 * A missing player gives `UnauthorizedException` (`UNAUTHENTICATED`), a refused
 * player `ForbiddenException` (`PERMISSION_DENIED`).
 */
@Injectable()
export class PolicyGuard implements CanActivate {
  private readonly logger = new Logger(PolicyGuard.name);

  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const meta = this.reflector.getAllAndOverride<PolicyMeta | undefined>(POLICY_META_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!meta) {
      // A missing marker is a bug, not a caller error: name the handler so it can be fixed.
      this.logger.error(
        `${context.getClass().name}.${context.getHandler().name} declares no authorization marker; refused`
      );
      throw new ForbiddenException("This operation declares no authorization");
    }
    if (meta.kind === "public") {
      return true;
    }

    const request = requestOf(context);
    if (meta.kind === "authenticated") {
      if (!loginSub(request[AUTH_PAYLOAD_KEY])) {
        throw new UnauthorizedException("You need to log in for this");
      }
      return true;
    }

    const user = linkedPlayer(request["user"]);
    if (!user) {
      throw new UnauthorizedException("You need to log in for this");
    }

    if (meta.kind === "loggedIn") {
      return true;
    }

    const policyContext: PolicyContext<never> = {
      user,
      args: argsOf(context, request) as never,
      loaded: cacheOf(request, operationKey(context)),
    };

    for (const policy of meta.policies) {
      if (await policy.can(policyContext)) {
        return true;
      }
    }

    throw new ForbiddenException({
      message: "You do not have permission to do this",
      policies: meta.policies.map((p) => p.name),
    });
  }
}

/** The request user only counts when it is a player row with a login. */
function linkedPlayer(user: unknown): PolicyUser | undefined {
  const candidate = user as Partial<PolicyUser> & { sub?: string };
  if (candidate?.id && candidate.sub && typeof candidate.hasAnyPermission === "function") {
    return candidate as PolicyUser;
  }
  return undefined;
}

function requestOf(context: ExecutionContext): Record<string, unknown> {
  if (context.getType<GqlContextType>() === "graphql") {
    return GqlExecutionContext.create(context).getContext<{ req: Record<string, unknown> }>().req;
  }
  return context.switchToHttp().getRequest();
}

function argsOf(context: ExecutionContext, request: Record<string, unknown>) {
  if (context.getType<GqlContextType>() === "graphql") {
    return GqlExecutionContext.create(context).getArgs();
  }
  return { params: request["params"], query: request["query"], body: request["body"] };
}

interface ResponsePath {
  key?: unknown;
  prev?: ResponsePath;
}

/**
 * The cache key: the root field's alias, also for a field resolver further down
 * a query. Under a mutation a field resolver runs after the write, so it gets a
 * cache of its own (keyed by its full path) and never checks against an entity
 * a policy loaded before the write.
 */
function operationKey(context: ExecutionContext): string {
  if (context.getType<GqlContextType>() === "graphql") {
    const info = GqlExecutionContext.create(context).getInfo<{
      path?: ResponsePath;
      operation?: { operation?: string };
    }>();
    let path = info?.path;
    if (info?.operation?.operation === "mutation" && path?.prev) {
      const keys: string[] = [];
      for (let p: ResponsePath | undefined = path; p; p = p.prev) {
        keys.unshift(String(p.key));
      }
      return keys.join(".");
    }
    while (path?.prev) {
      path = path.prev;
    }
    return String(path?.key ?? "");
  }
  return "http";
}

function cacheOf(request: Record<string, unknown>, key: string) {
  let caches = request[POLICY_CACHE_KEY] as Map<string, Map<string, unknown>> | undefined;
  if (!caches) {
    caches = new Map();
    request[POLICY_CACHE_KEY] = caches;
  }
  let cache = caches.get(key);
  if (!cache) {
    cache = new Map();
    caches.set(key, cache);
  }
  return cache;
}
