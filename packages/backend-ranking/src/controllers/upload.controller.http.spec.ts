import { PolicyGuard, testPlayer } from "@badman/backend-authorization";
import { UploadGuard } from "@badman/backend-utils";
import { BadRequestException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { UpdateRankingService } from "../services";
import { UploadRankingController } from "./upload.controller";

/**
 * Sends real requests through the routes, with `PolicyGuard` registered
 * globally the way `AuthorizationModule` does it. `request.user` is set by a
 * hook that stands in for PermGuard.
 */
describe("ranking upload routes", () => {
  let app: NestFastifyApplication;
  let requestUser: unknown;
  const uploadGuard = { canActivate: jest.fn() };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [UploadRankingController],
      providers: [
        { provide: APP_GUARD, useClass: PolicyGuard },
        { provide: UpdateRankingService, useValue: { processFileUpload: jest.fn() } },
        { provide: ConfigService, useValue: { get: jest.fn() } },
      ],
    })
      .overrideGuard(UploadGuard)
      .useValue(uploadGuard)
      .compile();

    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app
      .getHttpAdapter()
      .getInstance()
      .addHook("onRequest", async (request) => {
        (request as unknown as { user: unknown }).user = requestUser;
      });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  beforeEach(() => {
    requestUser = undefined;
    uploadGuard.canActivate.mockReset().mockImplementation(() => {
      throw new BadRequestException("reached the upload guard");
    });
  });

  afterAll(() => app.close());

  const routes = ["/ranking/upload/preview", "/ranking/upload/process"];
  const post = (url: string) => app.inject({ method: "POST", url });

  it.each(routes)("%s answers 401 without a login", async (url) => {
    const response = await post(url);

    expect(response.statusCode).toBe(401);
    expect(uploadGuard.canActivate).not.toHaveBeenCalled();
  });

  it.each(routes)("%s answers 403 without edit:ranking", async (url) => {
    requestUser = testPlayer([]);

    const response = await post(url);

    expect(response.statusCode).toBe(403);
    expect(uploadGuard.canActivate).not.toHaveBeenCalled();
  });

  it.each(routes)("%s lets a ranking administrator through to the upload", async (url) => {
    requestUser = testPlayer(["edit:ranking"]);

    const response = await post(url);

    expect(response.statusCode).toBe(400);
    expect(uploadGuard.canActivate).toHaveBeenCalledTimes(1);
  });
});
