import { Controller, Get, Logger, VERSION_NEUTRAL, VersioningType } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { ApiExceptionFilter } from "./app/filters/api-exception.filter";
import { corsOptions } from "./cors";
import { FRONTEND_KEY_HEADER, registerRateLimit, RateLimitSettings } from "./rate-limit";

@Controller("thing")
class ThingController {
  @Get()
  thing() {
    return { ok: true };
  }
}

@Controller({ path: "/health", version: VERSION_NEUTRAL })
class HealthController {
  @Get()
  health() {
    return { status: "ok" };
  }
}

const FRONTEND_KEY = "k".repeat(40);
const settings: RateLimitSettings = {
  max: 2,
  windowMs: 60_000,
  frontendMax: 4,
  frontendKey: FRONTEND_KEY,
};
/** Stands in for the token check: `Bearer valid-<name>` is the login `<name>`. */
const loginSubOf = async (headers: Record<string, unknown>) => {
  const match = /^Bearer valid-(.+)$/.exec(String(headers["authorization"] ?? ""));
  return match?.[1];
};

/** The API's set-up around the rate limit: proxy trust, prefix, versioning, CORS, error filter. */
async function createApp(): Promise<NestFastifyApplication> {
  const moduleRef = await Test.createTestingModule({
    controllers: [ThingController, HealthController],
  }).compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter({ trustProxy: 1 }),
    { logger: false }
  );
  app.setGlobalPrefix("api");
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });
  app.enableCors(corsOptions(undefined));
  app.useGlobalFilters(new ApiExceptionFilter(app.getHttpAdapter()));
  await registerRateLimit(app, settings, loginSubOf);
  // Apollo's route, outside the `api` prefix.
  app
    .getHttpAdapter()
    .getInstance()
    .post("/graphql", async () => ({ data: { ok: true } }));
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

describe("rate limit over HTTP (BAD-487)", () => {
  let app: NestFastifyApplication;

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    app = await createApp();
  });

  afterEach(async () => {
    await app.close();
    jest.restoreAllMocks();
  });

  const get = (url: string, headers: Record<string, string> = {}, remoteAddress = "10.0.0.1") =>
    app.inject({ method: "GET", url, headers, remoteAddress });
  const graphql = (headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/graphql",
      headers: { "content-type": "application/json", ...headers },
      payload: { query: "{ ok }" },
      remoteAddress: "10.0.0.1",
    });
  const fromClient = (ip: string) => ({ "x-forwarded-for": ip });

  it("answers a REST caller over the limit with 429, RATE_LIMITED and Retry-After", async () => {
    expect((await get("/api/v1/thing", fromClient("1.1.1.1"))).statusCode).toBe(200);
    expect((await get("/api/v1/thing", fromClient("1.1.1.1"))).statusCode).toBe(200);

    const refused = await get("/api/v1/thing", {
      ...fromClient("1.1.1.1"),
      origin: "https://app.example",
    });

    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(refused.headers["access-control-allow-origin"]).toBe("https://app.example");
    expect(refused.json()).toEqual(
      expect.objectContaining({
        statusCode: 429,
        code: "RATE_LIMITED",
        retryAfter: expect.any(Number),
      })
    );
  });

  it("answers a GraphQL caller over the limit with a GraphQL error carrying RATE_LIMITED", async () => {
    const headers = fromClient("2.2.2.2");
    expect((await graphql(headers)).statusCode).toBe(200);
    expect((await graphql(headers)).statusCode).toBe(200);

    const refused = await graphql(headers);

    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({
      errors: [
        expect.objectContaining({
          extensions: expect.objectContaining({ code: "RATE_LIMITED" }),
        }),
      ],
    });
  });

  it("counts GraphQL and REST requests of one caller together", async () => {
    const headers = fromClient("3.3.3.3");
    await get("/api/v1/thing", headers);
    await graphql(headers);
    expect((await get("/api/v1/thing", headers)).statusCode).toBe(429);
  });

  it("keeps clients behind the proxy apart, by the address the proxy reports", async () => {
    await get("/api/v1/thing", fromClient("4.4.4.4"));
    await get("/api/v1/thing", fromClient("4.4.4.4"));
    expect((await get("/api/v1/thing", fromClient("4.4.4.4"))).statusCode).toBe(429);
    expect((await get("/api/v1/thing", fromClient("5.5.5.5"))).statusCode).toBe(200);
  });

  it("ignores addresses a client puts in front of the one the proxy adds", async () => {
    await get("/api/v1/thing", fromClient("6.6.6.6"));
    await get("/api/v1/thing", fromClient("6.6.6.6"));
    // The proxy appends the real address; a made-up one before it does not open a new bucket.
    expect((await get("/api/v1/thing", fromClient("9.9.9.9, 6.6.6.6"))).statusCode).toBe(429);
  });

  it("counts a login's requests together from any address, apart from its IP", async () => {
    const login = { authorization: "Bearer valid-player-1" };
    await get("/api/v1/thing", { ...login, ...fromClient("7.7.7.1") });
    await get("/api/v1/thing", { ...login, ...fromClient("7.7.7.2") });
    expect((await get("/api/v1/thing", { ...login, ...fromClient("7.7.7.3") })).statusCode).toBe(
      429
    );
    // The IP itself still has its own requests left.
    expect((await get("/api/v1/thing", fromClient("7.7.7.1"))).statusCode).toBe(200);
  });

  it("gives the frontend server's anonymous requests the bigger frontend bucket", async () => {
    const frontend = { [FRONTEND_KEY_HEADER]: FRONTEND_KEY, ...fromClient("8.8.8.8") };
    for (let i = 0; i < settings.frontendMax; i++) {
      expect((await get("/api/v1/thing", frontend)).statusCode).toBe(200);
    }
    expect((await get("/api/v1/thing", frontend)).statusCode).toBe(429);
  });

  it("counts a wrong frontend key as a normal caller", async () => {
    const guess = { [FRONTEND_KEY_HEADER]: "guess", ...fromClient("8.8.4.4") };
    await get("/api/v1/thing", guess);
    await get("/api/v1/thing", guess);
    expect((await get("/api/v1/thing", guess)).statusCode).toBe(429);
  });

  it("never limits the health check", async () => {
    for (let i = 0; i < settings.max + 3; i++) {
      expect((await get("/api/health", fromClient("1.2.3.4"))).statusCode).toBe(200);
    }
  });
});
