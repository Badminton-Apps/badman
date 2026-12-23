import { Player } from "@badman/backend-database";
import {
  ExecutionContext,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { JwtService } from "@nestjs/jwt";
import { generateKeyPairSync } from "crypto";
import { SigningKeyNotFoundError } from "jwks-rsa";
import { TokenVerifier } from "../services/token-verifier.service";
import { AUTH_PAYLOAD_KEY } from "../utils";
import { AllowAnonymous } from "./anonymous.decorator";
import { PermGuard } from "./auth.decorator";

const ISSUER = "https://badman.test";
const AUDIENCE = "badman-api";

const keyPair = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
const current = keyPair();
const other = keyPair();

const jwt = new JwtService();

function token(
  options: {
    kid?: string;
    privateKey?: string;
    audience?: string;
    issuer?: string;
    expiresIn?: number;
    sub?: string;
  } = {}
) {
  const {
    kid = "key-2",
    privateKey = current.privateKey,
    audience = AUDIENCE,
    issuer = `${ISSUER}/`,
    expiresIn = 3600,
  } = options;
  return jwt.sign(
    { sub: options.sub ?? "auth0|player-1" },
    {
      algorithm: "RS256",
      privateKey,
      audience,
      issuer,
      expiresIn,
      ...(kid ? { keyid: kid } : {}),
    }
  );
}

class Handlers {
  guarded() {
    return true;
  }

  @AllowAnonymous()
  open() {
    return true;
  }
}

function contextFor(request: Record<string, unknown>, handler: keyof Handlers = "guarded") {
  return {
    getType: () => "http",
    getHandler: () => Handlers.prototype[handler],
    getClass: () => Handlers,
    // Nest passes (request, reply, next) for HTTP handlers.
    getArgs: () => [request, {}, () => undefined],
    getArgByIndex: (i: number) => [request, {}, () => undefined][i],
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function bearer(value: string) {
  return { headers: { authorization: `Bearer ${value}` } } as Record<string, unknown>;
}

describe("PermGuard (BAD-471)", () => {
  let guard: PermGuard;
  let getSigningKey: jest.Mock;

  beforeEach(() => {
    const config = {
      get: (key: string) => ({ AUTH0_ISSUER_URL: ISSUER, AUTH0_AUDIENCE: AUDIENCE })[key],
    } as unknown as ConfigService;
    const verifier = new TokenVerifier(jwt, config);
    guard = new PermGuard(new Reflector(), verifier);
    getSigningKey = jest.fn(async (kid: string) => {
      if (kid !== "key-2") {
        throw new SigningKeyNotFoundError(`Unable to find a signing key that matches '${kid}'`);
      }
      return { getPublicKey: () => current.publicKey };
    });
    (verifier as unknown as { jwksClient: { getSigningKey: jest.Mock } }).jwksClient = {
      getSigningKey,
    };
  });

  afterEach(() => jest.restoreAllMocks());

  it("lets a request without a token through without a user", async () => {
    const request: Record<string, unknown> = { headers: {} };
    await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);
    expect(request["user"]).toBeUndefined();
    expect(request[AUTH_PAYLOAD_KEY]).toBeUndefined();
  });

  it("does not look at the token of an anonymous route", async () => {
    await expect(guard.canActivate(contextFor(bearer("garbage"), "open"))).resolves.toBe(true);
    expect(getSigningKey).not.toHaveBeenCalled();
  });

  it("verifies the token with the signing key the token names", async () => {
    const player = { id: "player-1", sub: "auth0|player-1" } as Player;
    jest.spyOn(Player, "findOne").mockResolvedValue(player);
    const request = bearer(token());

    await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);

    expect(getSigningKey).toHaveBeenCalledWith("key-2");
    expect(request["user"]).toBe(player);
    expect(request[AUTH_PAYLOAD_KEY]).toEqual(expect.objectContaining({ sub: "auth0|player-1" }));
  });

  it("keeps a login without a player off request.user and only sets the payload", async () => {
    jest.spyOn(Player, "findOne").mockResolvedValue(null);
    const request = bearer(token({ sub: "auth0|new" }));

    await expect(guard.canActivate(contextFor(request))).resolves.toBe(true);

    expect(request["user"]).toBeUndefined();
    expect(request[AUTH_PAYLOAD_KEY]).toEqual(expect.objectContaining({ sub: "auth0|new" }));
  });

  it("refuses a token without a key id", async () => {
    await expect(guard.canActivate(contextFor(bearer(token({ kid: "" }))))).rejects.toBeInstanceOf(
      UnauthorizedException
    );
    expect(getSigningKey).not.toHaveBeenCalled();
  });

  it("refuses a token whose key id is not published", async () => {
    await expect(
      guard.canActivate(contextFor(bearer(token({ kid: "retired-key" }))))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses a token signed with another key", async () => {
    await expect(
      guard.canActivate(contextFor(bearer(token({ privateKey: other.privateKey }))))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses a token for another audience", async () => {
    await expect(
      guard.canActivate(contextFor(bearer(token({ audience: "someone-else" }))))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses a token from another issuer", async () => {
    await expect(
      guard.canActivate(contextFor(bearer(token({ issuer: "https://elsewhere.test/" }))))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses an expired token", async () => {
    await expect(
      guard.canActivate(contextFor(bearer(token({ expiresIn: -60 }))))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses a token signed with HS256 instead of RS256", async () => {
    // Algorithm confusion: the public key used as an HMAC secret must not pass.
    const forged = jwt.sign(
      { sub: "auth0|player-1" },
      {
        algorithm: "HS256",
        secret: current.publicKey,
        audience: AUDIENCE,
        issuer: `${ISSUER}/`,
        keyid: "key-2",
      }
    );
    await expect(guard.canActivate(contextFor(bearer(forged)))).rejects.toBeInstanceOf(
      UnauthorizedException
    );
  });

  it("answers 503, not 401, when the signing keys cannot be fetched", async () => {
    // A failure on our side must not make clients log people out.
    getSigningKey.mockRejectedValue(new Error("getaddrinfo ENOTFOUND"));
    await expect(guard.canActivate(contextFor(bearer(token())))).rejects.toBeInstanceOf(
      ServiceUnavailableException
    );
  });

  it("refuses a token that is not a JWT", async () => {
    await expect(guard.canActivate(contextFor(bearer("not-a-jwt")))).rejects.toBeInstanceOf(
      UnauthorizedException
    );
  });

  it("checks the token once per request, however many fields run the guard (BAD-486)", async () => {
    const player = { id: "player-1", sub: "auth0|player-1" } as Player;
    const findOne = jest.spyOn(Player, "findOne").mockResolvedValue(player);
    const request = bearer(token());

    await guard.canActivate(contextFor(request));
    await guard.canActivate(contextFor(request));
    await guard.canActivate(contextFor(request));

    expect(getSigningKey).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(request["user"]).toBe(player);
  });

  it("shares one token check between fields that run at the same time", async () => {
    const player = { id: "player-1", sub: "auth0|player-1" } as Player;
    const findOne = jest.spyOn(Player, "findOne").mockResolvedValue(player);
    const request = bearer(token());

    await Promise.all([
      guard.canActivate(contextFor(request)),
      guard.canActivate(contextFor(request)),
    ]);

    expect(getSigningKey).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledTimes(1);
  });

  it("refuses an invalid token for every field that runs at the same time", async () => {
    const request = bearer("not-a-jwt");
    const results = await Promise.allSettled([
      guard.canActivate(contextFor(request)),
      guard.canActivate(contextFor(request)),
    ]);

    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  });

  it("keeps refusing an invalid token on every later call of the same request", async () => {
    const request = bearer("not-a-jwt");
    await expect(guard.canActivate(contextFor(request))).rejects.toBeInstanceOf(
      UnauthorizedException
    );
    await expect(guard.canActivate(contextFor(request))).rejects.toBeInstanceOf(
      UnauthorizedException
    );
  });

  it("does not turn a failing player lookup into a login error", async () => {
    // A database error is not the caller's fault; "log in again" would be wrong.
    jest.spyOn(Player, "findOne").mockRejectedValue(new Error("connection lost"));
    await expect(guard.canActivate(contextFor(bearer(token())))).rejects.toThrow("connection lost");
  });
});
