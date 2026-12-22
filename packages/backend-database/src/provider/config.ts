import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SequelizeModuleOptions, SequelizeOptionsFactory } from "@nestjs/sequelize";
import { Model, ModelCtor } from "sequelize-typescript";
import * as sequelizeModels from "../models";
import { ConfigType } from "@badman/utils";

@Injectable()
export class SequelizeConfigProvider implements SequelizeOptionsFactory {
  private readonly logger = new Logger(SequelizeConfigProvider.name);
  constructor(private readonly configService: ConfigService<ConfigType>) {}

  async createSequelizeOptions(): Promise<SequelizeModuleOptions> {
    const env = this.configService.get<"production" | "development" | "test" | "staging">(
      "NODE_ENV"
    );

    this.logger.log(`Loading ${env} config`);

    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];

    const dbLogging = this.configService.get<boolean>("DB_LOGGING");
    const slowQueryMs = Number(this.configService.get<string>("DB_SLOW_QUERY_MS") ?? "500");
    const slowLogger = this.logger;
    const slowQueryLog = (sql: string, timingMs?: number) => {
      if (typeof timingMs === "number" && timingMs >= slowQueryMs) {
        slowLogger.warn(`slow query (${timingMs}ms): ${sql.slice(0, 500)}`);
      }
    };
    const logging = dbLogging ? (sql: string) => slowLogger.debug(sql) : slowQueryLog;

    const dialect = this.configService.get("DB_DIALECT");

    let options: SequelizeModuleOptions = {
      logging,
      benchmark: true,
    };

    if (dialect === "postgres") {
      require("pg");

      options = {
        ...options,
        dialect,
        host: this.configService.get("DB_IP"),
        port: +this.configService.get("DB_PORT"),
        username: this.configService.get("DB_USER"),
        password: this.configService.get("DB_PASSWORD"),
        database: this.configService.get("DB_DATABASE"),
        ssl: this.configService.get<boolean>("DB_SSL"),
        logQueryParameters: true,
        dialectOptions: {
          ssl: this.configService.get<boolean>("DB_SSL") === true,
        },
        pool: this.poolOptions(),
      };
    } else if (!dialect || dialect === "sqlite") {
      options = {
        ...options,
        dialect: dialect ?? "sqlite",
        storage:
          (this.configService.get("DB_STORAGE") ?? env == "test") ? ":memory:" : "database.sqlite",
      };
    }

    // log the options when in development
    if (env !== "production") {
      this.logger.debug({
        logging: this.configService.get<boolean>("DB_LOGGING"),
        dialect: options.dialect,
        host: options.host,
        port: options.port,
        username: options.username,
        pool: options.pool,
        database: options.database ?? options.storage,
        ssl: options.ssl,
      });
    }

    options.models = models;

    return options;
  }

  /**
   * Sequelize's defaults (max 5, idle 10 s) close connections after a quiet
   * moment, so the next request pays for a new one (73 ms with SSL in
   * production). The default max stays 5 so a service without settings cannot
   * exhaust the server; each service sets its own values (BAD-413, sizing in
   * specs/040-s2-slow-queries/plan.md).
   */
  private poolOptions() {
    const read = (key: keyof ConfigType, fallback: number) => {
      const value = this.configService.get(key);
      return value === undefined || value === null || value === "" ? fallback : Number(value);
    };
    const max = read("DB_POOL_MAX", 5);
    const min = read("DB_POOL_MIN", 0);
    if (min > max) {
      this.logger.warn(`DB_POOL_MIN (${min}) is above DB_POOL_MAX (${max}); using ${max}`);
    }
    return {
      max,
      min: Math.min(min, max),
      idle: read("DB_POOL_IDLE_MS", 60_000),
      acquire: read("DB_POOL_ACQUIRE_MS", 60_000),
    };
  }
}
