import { Logtail } from "@logtail/node";
import { LogtailTransport } from "@logtail/winston";
import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { utilities as nestWinstonModuleUtilities, WinstonModule } from "nest-winston";
import { format, transports } from "winston";
import { ILoggingConfig } from "./interfaces/logging.config";
import { ConfigType, LogLevel } from "@badman/utils";
import { RequestContext } from "./request-context";

const { combine, timestamp, errors, ms, json } = format;

/** Adds the current request or job id to every log line (spec 041, FR-036). */
export const addRequestIdFormat: ReturnType<typeof format> = format((info) => {
  const requestId = RequestContext.currentRequestId();
  if (requestId) {
    info["requestId"] = requestId;
  }
  return info;
});

/**
 * The log level: `LOG_LEVEL` when set, otherwise `info` in production and `debug` elsewhere
 * (spec 041, FR-038).
 */
export function resolveLogLevel(nodeEnv: string | undefined, configured?: LogLevel): LogLevel {
  if (configured) {
    return configured;
  }
  return nodeEnv === "production" ? "info" : "debug";
}

@Module({
  imports: [],
})
export class LoggingModule {
  // create a for root async method
  static forRoot(config?: ILoggingConfig) {
    const addAppNameFormat = format((info) => {
      info["appname"] = config?.name || "Badman";
      return info;
    });

    const addVersionNumberFormat = format((info) => {
      info["version"] = config?.version || "0.0.0";
      return info;
    });

    const logFileFormat = format.printf(({ level, message, timestamp, stack }) => {
      let resultMessage = `${timestamp} ${level}: ${message}`;

      if (stack) {
        resultMessage += `${JSON.stringify(stack)}`;
      }

      return resultMessage;
    });

    return {
      module: LoggingModule,
      imports: [
        WinstonModule.forRootAsync({
          imports: [ConfigModule],
          useFactory: (configService: ConfigService<ConfigType>) => {
            const level = resolveLogLevel(
              configService.get("NODE_ENV"),
              config?.level ?? configService.get("LOG_LEVEL")
            );
            if (configService.get("NODE_ENV") === "production") {
              const token = configService.get("LOGTAIL_TOKEN");
              if (!token) {
                throw new Error("LOGTAIL_TOKEN is not defined in .env file");
              }

              const logtail = new Logtail(token, {
                endpoint: "https://in.logtail.com",
              });
              return {
                level,
                format: combine(
                  addRequestIdFormat(),
                  addAppNameFormat(),
                  addVersionNumberFormat(),
                  errors({ stack: true }),
                  timestamp(),
                  ms(),
                  json()
                ),
                transports: [
                  new LogtailTransport(logtail),
                  new transports.Console({
                    format: nestWinstonModuleUtilities.format.nestLike("Badman", {
                      colors: true,
                      prettyPrint: true,
                    }),
                  }),
                ],
              };
            } else {
              return {
                level,
                format: combine(
                  addRequestIdFormat(),
                  errors({ stack: true }),
                  nestWinstonModuleUtilities.format.nestLike("Badman", {
                    colors: true,
                    prettyPrint: true,
                  })
                ),
                transports: [
                  new transports.Console(),
                  new transports.File({
                    filename: `info-${config?.name}.log`,
                    level,
                    format: combine(timestamp(), logFileFormat),
                    options: { flags: "w" },
                  }),
                ],
              };
            }
          },
          inject: [ConfigService],
        }),
      ],
    };
  }
}
