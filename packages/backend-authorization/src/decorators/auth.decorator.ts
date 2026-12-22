import { Player } from "@badman/backend-database";
import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Headers, TokenVerifier } from "../services/token-verifier.service";
import { AUTH_PAYLOAD_KEY, getRequest, loginSub } from "../utils";
import { ALLOW_ANONYMOUS_META_KEY } from "./anonymous.decorator";

/** Request property holding `PermGuard`'s token check for the request, as a promise. */
export const AUTH_HANDLED_KEY = "badmanAuthHandled";

/**
 * Validates the bearer token of every request (global guard).
 *
 * - No token: the request goes on anonymously; operations decide what that
 *   caller may do.
 * - Invalid token: `UnauthorizedException`.
 * - Signing keys cannot be fetched from Auth0: `ServiceUnavailableException`,
 *   so clients do not log people out for a problem on our side.
 * - Valid token: its payload goes to `request.authPayload`, and the player
 *   whose `sub` matches goes to `request.user`. A login without a player
 *   leaves `request.user` empty, so it is never treated as a player (BAD-471).
 *
 * The token checks themselves are in `TokenVerifier`.
 *
 * Guards also run on GraphQL field resolvers (BAD-486), so this guard runs many
 * times per request, also in parallel for the root fields of one document. The
 * first run stores the token check on the request as a promise; every other run
 * awaits that same promise, so the token is checked once per request and an
 * invalid token fails every call.
 */
@Injectable()
export class PermGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private tokens: TokenVerifier
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(ALLOW_ANONYMOUS_META_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = getRequest(context);
    if (!request) {
      return true;
    }
    // Awaiting a rejected promise throws again, so an invalid token fails every call.
    request[AUTH_HANDLED_KEY] ??= this.authenticate(request);
    await request[AUTH_HANDLED_KEY];
    return true;
  }

  private async authenticate(request: Record<string, unknown>): Promise<void> {
    const token = TokenVerifier.bearerToken(request["headers"] as Headers);
    if (!token) {
      return;
    }
    const payload = await this.tokens.verify(token);
    request[AUTH_PAYLOAD_KEY] = payload;
    const player = await this.playerOf(payload);
    if (player) {
      request["user"] = player;
    }
  }

  private async playerOf(payload: { sub?: string }): Promise<Player | null> {
    const sub = loginSub(payload);
    return sub ? Player.findOne({ where: { sub } }) : null;
  }
}
