/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import "./instrument";

import { Logger, VersioningType } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { WINSTON_MODULE_NEST_PROVIDER } from "nest-winston";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { AppModule } from "./app";
import { corsOptions } from "./cors";
import { rateLimitSettings, registerRateLimit, trustProxyHops } from "./rate-limit";
import { TokenVerifier } from "@badman/backend-authorization";
import { registerRequestContext } from "./request-context";

import fmp from "@fastify/multipart";
import { RedisIoAdapter } from "@badman/backend-websockets";
import compression from "@fastify/compress";
import RedisMemoryServer from "redis-memory-server";

async function bootstrap() {
  Logger.debug("Starting application");
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      bodyLimit: 10048576,
      // Only the proxies in front of the API may report the client IP (BAD-487).
      trustProxy: trustProxyHops(process.env["NODE_ENV"], process.env["TRUST_PROXY_HOPS"]),
    }),
    {
      bufferLogs: true,
    }
  );
  const configService = app.get<ConfigService>(ConfigService);
  Logger.debug("Application created");

  if (configService.get<string>("NODE_ENV") === "test") {
    Logger.verbose(
      `Starting redis memory server for test environment on port ${configService.get("REDIS_PORT") || 6379}`
    );
    const redisMemoryServer = new RedisMemoryServer({
      instance: {
        port: configService.get("REDIS_PORT") || 6379,
      },
    });

    try {
      await redisMemoryServer.start();
    } catch (error) {
      Logger.error("Error starting redis memory server", error);
      process.exit(1);
    }
  }

  registerRequestContext(app.getHttpAdapter().getInstance());
  Logger.debug("Request ids enabled");

  app.setGlobalPrefix("api");
  Logger.debug("Set global prefix");

  await app.register(fmp as never);
  Logger.debug("multipart registered");

  app.useLogger(app.get(WINSTON_MODULE_NEST_PROVIDER));
  Logger.debug("Logger registered");

  await app.register(compression as never);

  Logger.debug("Compression enabled");

  app.enableCors(corsOptions(configService.get<string>("CORS_ORIGINS")));
  Logger.debug("Cors enabled");

  // After CORS, so a 429 still carries the CORS headers (BAD-487).
  const tokens = app.get(TokenVerifier);
  const rateLimit = rateLimitSettings({
    RATE_LIMIT_MODE: configService.get("RATE_LIMIT_MODE"),
    RATE_LIMIT_MAX: configService.get("RATE_LIMIT_MAX"),
    RATE_LIMIT_WINDOW_MS: configService.get("RATE_LIMIT_WINDOW_MS"),
    RATE_LIMIT_FRONTEND_MAX: configService.get("RATE_LIMIT_FRONTEND_MAX"),
    RATE_LIMIT_FRONTEND_KEY: configService.get("RATE_LIMIT_FRONTEND_KEY"),
  });
  await registerRateLimit(app, rateLimit, (headers) => tokens.loginSubOf(headers));
  Logger.log(`Rate limit mode: ${rateLimit.mode}`);

  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: "1",
  });
  Logger.debug("Versioning enabled");

  const redisHost = configService.get("REDIS_HOST");

  if (redisHost) {
    const redisPass = configService.get("REDIS_PASSWORD");
    const redisIoAdapter = new RedisIoAdapter(app);

    let redisUrl = redisPass ? `redis://:${redisPass}@` : "redis://";
    redisUrl += `${redisHost}:${configService.get("REDIS_PORT")}`;

    await redisIoAdapter.connectToRedis(redisUrl);

    app.useWebSocketAdapter(redisIoAdapter);
  }

  Logger.debug("Extensions loaded");

  const port = configService.get("PORT") || 5010;
  await app.listen(port, "0.0.0.0", (error) => {
    if (error) {
      process.exit(1);
    }
  });

  Logger.debug(
    `🚀 Application is running on: ${await app.getUrl()}. level: ${configService.get("NODE_ENV")}`
  );
}

try {
  bootstrap();
} catch (error) {
  Logger.error(error);
}
