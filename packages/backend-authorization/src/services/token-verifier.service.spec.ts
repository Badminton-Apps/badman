import { ConfigService } from "@nestjs/config";
import { JwtService } from "@nestjs/jwt";
import { generateKeyPairSync } from "crypto";
import { SigningKeyNotFoundError } from "jwks-rsa";
import { TokenVerifier } from "./token-verifier.service";

const ISSUER = "https://badman.test";
const AUDIENCE = "badman-api";
const keys = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const jwt = new JwtService();

const token = (sub = "auth0|player-1", audience = AUDIENCE) =>
  jwt.sign(
    { sub },
    {
      algorithm: "RS256",
      privateKey: keys.privateKey,
      audience,
      issuer: `${ISSUER}/`,
      expiresIn: 3600,
      keyid: "key-1",
    }
  );

describe("TokenVerifier.loginSubOf (BAD-487)", () => {
  let verifier: TokenVerifier;
  let getSigningKey: jest.Mock;

  beforeEach(() => {
    const config = {
      get: (key: string) => ({ AUTH0_ISSUER_URL: ISSUER, AUTH0_AUDIENCE: AUDIENCE })[key],
    } as unknown as ConfigService;
    verifier = new TokenVerifier(jwt, config);
    getSigningKey = jest.fn(async (kid: string) => {
      if (kid !== "key-1") throw new SigningKeyNotFoundError("unknown");
      return { getPublicKey: () => keys.publicKey };
    });
    (verifier as unknown as { jwksClient: { getSigningKey: jest.Mock } }).jwksClient = {
      getSigningKey,
    };
  });

  it("gives the subject of a valid bearer token", async () => {
    await expect(verifier.loginSubOf({ authorization: `Bearer ${token()}` })).resolves.toBe(
      "auth0|player-1"
    );
  });

  it.each([
    ["no header", {}],
    ["another scheme", { authorization: `Basic ${token()}` }],
    ["a token for another audience", { authorization: `Bearer ${token("x", "other")}` }],
    ["a token that is not a JWT", { authorization: "Bearer garbage" }],
  ])("gives nothing for %s", async (_what, headers) => {
    await expect(verifier.loginSubOf(headers)).resolves.toBeUndefined();
  });

  it("gives nothing, without throwing, when the signing keys cannot be fetched", async () => {
    getSigningKey.mockRejectedValue(new Error("getaddrinfo ENOTFOUND"));
    await expect(
      verifier.loginSubOf({ authorization: `Bearer ${token()}` })
    ).resolves.toBeUndefined();
  });
});
