import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { JwksClient, SigningKeyNotFoundError } from "jwks-rsa";
import { loginSub } from "../utils/login-sub";

export type Headers = Record<string, string | string[] | undefined> | undefined;

/**
 * Verifies Auth0 access tokens (RS256, signing key from Auth0's key set,
 * audience and issuer from config). Used by `PermGuard` for every request, and
 * by the API's rate limit to count a login's requests together (BAD-487).
 */
@Injectable()
export class TokenVerifier {
  private readonly logger = new Logger(TokenVerifier.name);
  private readonly jwksClient: JwksClient;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService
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

  /** The token of an `Authorization: Bearer <token>` header. */
  static bearerToken(headers: Headers): string | undefined {
    const header = headers?.["authorization"];
    const [type, token] = (typeof header === "string" ? header : "").split(" ");
    return type === "Bearer" && token ? token : undefined;
  }

  /**
   * The payload of a valid token. Throws `UnauthorizedException` for an invalid
   * one, and `ServiceUnavailableException` when Auth0's signing keys cannot be
   * fetched, so clients do not log people out for a problem on our side.
   */
  async verify(token: string, { log = true } = {}): Promise<{ sub?: string }> {
    const kid = this.jwtService.decode<{ header?: { kid?: unknown } } | null>(token, {
      complete: true,
    })?.header?.kid;
    if (typeof kid !== "string" || kid.length === 0) {
      throw this.invalidToken("no key id", log);
    }

    // The key the token names, so Auth0 can rotate keys without a deploy.
    let publicKey: string;
    try {
      publicKey = (await this.jwksClient.getSigningKey(kid)).getPublicKey();
    } catch (e) {
      if (e instanceof SigningKeyNotFoundError) {
        throw this.invalidToken("unknown key id", log);
      }
      if (log) this.logger.error(`Could not fetch the signing keys: ${messageOf(e)}`);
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
      throw this.invalidToken(messageOf(e), log);
    }
  }

  /**
   * The Auth0 subject of the request's bearer token when it is valid, else
   * `undefined`. Never throws and logs nothing: `PermGuard` refuses and logs an
   * invalid token later in the same request.
   */
  async loginSubOf(headers: Headers): Promise<string | undefined> {
    const token = TokenVerifier.bearerToken(headers);
    if (!token) return undefined;
    try {
      return loginSub(await this.verify(token, { log: false }));
    } catch {
      return undefined;
    }
  }

  private invalidToken(reason: string, log: boolean) {
    if (log) this.logger.warn(`Invalid token: ${reason}`);
    return new UnauthorizedException();
  }
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
