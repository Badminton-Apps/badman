import { Player } from "@badman/backend-database";
import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { TokenVerifier } from "../services/token-verifier.service";
import { AUTH_PAYLOAD_KEY, getRequest, loginSub } from "../utils";
import { ALLOW_ANONYMOUS_META_KEY } from "./anonymous.decorator";

/** Request property `PermGuard` sets once it has handled the request's token. */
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
 * times per request. Only the first run does the work; the others see the
 * request marked as handled and return at once.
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
    if (!request || request[AUTH_HANDLED_KEY]) {
      return true;
    }
    const token = TokenVerifier.bearerToken(request.headers);
    if (token) {
      const payload = await this.tokens.verify(token);
      request[AUTH_PAYLOAD_KEY] = payload;
      const player = await this.playerOf(payload);
      if (player) {
        request["user"] = player;
      }
    }
    // Set only once the token is checked: an invalid token keeps failing every field.
    request[AUTH_HANDLED_KEY] = true;
    return true;
  }

  private async playerOf(payload: { sub?: string }): Promise<Player | null> {
    const sub = loginSub(payload);
    return sub ? Player.findOne({ where: { sub } }) : null;
  }
}
