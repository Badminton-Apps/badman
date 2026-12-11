import { Player } from "@badman/backend-database";
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { FastifyRequest } from "fastify";
import { JwksClient, SigningKeyNotFoundError } from "jwks-rsa";
import { AUTH_PAYLOAD_KEY, getRequest, loginSub } from "../utils";
import { ALLOW_ANONYMOUS_META_KEY } from "./anonymous.decorator";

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
 */
@Injectable()
export class PermGuard implements CanActivate {
  private readonly _logger = new Logger(PermGuard.name);
  private readonly jwksClient: JwksClient;

  constructor(
    private jwtService: JwtService,
    private reflector: Reflector,
    private configService: ConfigService
  ) {
    this.jwksClient = new JwksClient({
      cache: true,
      // Keys stay cached for a day, so made-up key ids, which use up the
      // fetch budget below, cannot push out the real keys. A rotated key has
      // a new id and is fetched on its first use.
      cacheMaxAge: 24 * 60 * 60 * 1000,
      // A token with an unknown key id makes the client fetch the key set
      // again; the rate limit stops such tokens from hammering Auth0.
      rateLimit: true,
      jwksRequestsPerMinute: 10,
      jwksUri: `${this.configService.get("AUTH0_ISSUER_URL")}/.well-known/jwks.json`,
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(ALLOW_ANONYMOUS_META_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = getRequest(context);
    const token = this.extractTokenFromHeader(request);
    if (!token) {
      return true;
    }

    const payload = await this.validateToken(token);

    request[AUTH_PAYLOAD_KEY] = payload;
    const player = await this.playerOf(payload);
    if (player) {
      request["user"] = player;
    }
    return true;
  }

  private extractTokenFromHeader(request: FastifyRequest): string | undefined {
    const [type, token] = request?.headers?.["authorization"]?.split(" ") ?? [];
    return type === "Bearer" ? token : undefined;
  }

  private async playerOf(payload: { sub?: string }): Promise<Player | null> {
    const sub = loginSub(payload);
    return sub ? Player.findOne({ where: { sub } }) : null;
  }

  private async validateToken(token: string): Promise<{ sub?: string }> {
    const kid = this.jwtService.decode<{ header?: { kid?: unknown } } | null>(token, {
      complete: true,
    })?.header?.kid;
    if (typeof kid !== "string" || kid.length === 0) {
      throw this.invalidToken("no key id");
    }

    // The key the token names, so Auth0 can rotate keys without a deploy.
    let publicKey: string;
    try {
      publicKey = (await this.jwksClient.getSigningKey(kid)).getPublicKey();
    } catch (e) {
      if (e instanceof SigningKeyNotFoundError) {
        throw this.invalidToken("unknown key id");
      }
      this._logger.error(`Could not fetch the signing keys: ${messageOf(e)}`);
      throw new ServiceUnavailableException("Logins cannot be checked right now");
    }

    try {
      return this.jwtService.verify(token, {
        algorithms: ["RS256"],
        publicKey,
        audience: this.configService.get("AUTH0_AUDIENCE"),
        issuer: `${this.configService.get("AUTH0_ISSUER_URL")}/`,
      });
    } catch (e) {
      throw this.invalidToken(messageOf(e));
    }
  }

  private invalidToken(reason: string) {
    this._logger.warn(`Invalid token: ${reason}`);
    return new UnauthorizedException();
  }
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
