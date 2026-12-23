import { Player } from "@badman/backend-database";
import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import { AUTH_PAYLOAD_KEY, getRequest, loginSub } from "../utils";

/** The caller's login, for operations marked `@Authenticated()`. */
export interface CurrentLogin {
  /** Auth0 subject of the validated token. */
  sub: string;
  /** The bearer token, only to ask Auth0 about this login. Never log it. */
  accessToken: string;
  /** The player linked to the login, when there is one. */
  player?: Player;
}

export function currentLoginOf(request: {
  user?: unknown;
  [AUTH_PAYLOAD_KEY]?: unknown;
  headers?: Record<string, unknown>;
}): CurrentLogin | undefined {
  const sub = loginSub(request?.[AUTH_PAYLOAD_KEY]);
  const header = request?.headers?.["authorization"];
  const [type, accessToken] = typeof header === "string" ? header.split(" ") : [];
  if (!sub || type !== "Bearer" || !accessToken) {
    return undefined;
  }
  const user = request.user as Partial<Player> | undefined;
  return { sub, accessToken, player: user?.id ? (user as Player) : undefined };
}

/**
 * Injects the caller's login (`CurrentLogin`). `undefined` without a valid
 * token; `@Authenticated()` refuses those callers before the handler runs.
 */
export const Login = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  currentLoginOf(getRequest(context))
);
