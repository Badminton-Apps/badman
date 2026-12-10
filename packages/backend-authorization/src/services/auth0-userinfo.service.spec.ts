import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Auth0UserinfoService } from "./auth0-userinfo.service";

describe("Auth0UserinfoService", () => {
  const token = "secret-access-token";
  let fetchMock: jest.Mock;
  let service: Auth0UserinfoService;
  const originalFetch = global.fetch;

  beforeEach(() => {
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const config = {
      get: (key: string) => (key === "AUTH0_ISSUER_URL" ? "https://login.example" : undefined),
    };
    service = new Auth0UserinfoService(config as unknown as ConfigService);
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function respond(status: number, body: unknown) {
    fetchMock.mockResolvedValue({ ok: status < 400, status, json: async () => body });
  }

  it("asks the issuer's /userinfo with the caller's token", async () => {
    respond(200, { email: "a@b.be", email_verified: true });

    await service.emailOf(token);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://login.example/userinfo",
      expect.objectContaining({ headers: { Authorization: `Bearer ${token}` } })
    );
  });

  it("returns the email and whether Auth0 verified it", async () => {
    respond(200, { email: "a@b.be", email_verified: true });
    await expect(service.emailOf(token)).resolves.toEqual({ email: "a@b.be", emailVerified: true });

    respond(200, { email: "a@b.be", email_verified: false });
    await expect(service.emailOf(token)).resolves.toEqual({
      email: "a@b.be",
      emailVerified: false,
    });
  });

  it("treats a missing email as unverified", async () => {
    respond(200, { sub: "auth0|1" });
    await expect(service.emailOf(token)).resolves.toEqual({
      email: undefined,
      emailVerified: false,
    });
  });

  it("returns no email when Auth0 refuses or fails, without logging the token", async () => {
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();

    respond(401, {});
    await expect(service.emailOf(token)).resolves.toEqual({
      email: undefined,
      emailVerified: false,
    });

    fetchMock.mockRejectedValue(new Error(`network down for ${token}`));
    await expect(service.emailOf(token)).resolves.toEqual({
      email: undefined,
      emailVerified: false,
    });

    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  });

  it("gives up after a timeout", async () => {
    respond(200, { email: "a@b.be", email_verified: true });
    await service.emailOf(token);

    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
