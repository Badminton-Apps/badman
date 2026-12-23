import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

export interface LoginEmail {
  email?: string;
  /** Auth0 says the owner of the login proved this email. */
  emailVerified: boolean;
}

const TIMEOUT_MS = 5000;

/**
 * Asks Auth0 which email belongs to a login. The access token carries no email,
 * so the profile claim flow asks `/userinfo` with the caller's own token
 * (research R5). Any failure counts as "no verified email": the claim then
 * becomes a request for an admin instead of failing.
 */
@Injectable()
export class Auth0UserinfoService {
  private readonly logger = new Logger(Auth0UserinfoService.name);

  constructor(private readonly configService: ConfigService) {}

  async emailOf(accessToken: string): Promise<LoginEmail> {
    const url = `${this.configService.get<string>("AUTH0_ISSUER_URL")}/userinfo`;
    try {
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        // Never log the token or the response body.
        this.logger.warn(`Auth0 /userinfo answered ${response.status}`);
        return { email: undefined, emailVerified: false };
      }
      const body = (await response.json()) as { email?: unknown; email_verified?: unknown };
      const email = typeof body.email === "string" ? body.email : undefined;
      return { email, emailVerified: !!email && body.email_verified === true };
    } catch (error) {
      const reason = error instanceof Error ? error.name : "unknown error";
      this.logger.warn(`Auth0 /userinfo failed (${reason})`);
      return { email: undefined, emailVerified: false };
    }
  }
}
