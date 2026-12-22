import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from "../models";
import { loadRootEnv } from "./root-env";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"];

/**
 * Connects an integration test suite to the dev Postgres from the environment (DB_* variables,
 * read from the repo root `.env`), with every model registered. Returns null when the suite should
 * skip: integration tests not enabled (RUN_INTEGRATION_TESTS=1), not Postgres, or not a local
 * database. `suite` names the suite in the skip message.
 */
export function connectIntegrationDb(suite: string, env = process.env): Sequelize | null {
  if (env["RUN_INTEGRATION_TESTS"] !== "1") {
    return null;
  }
  loadRootEnv(env);
  if (env["DB_DIALECT"] !== "postgres") {
    console.warn(`${suite} need DB_DIALECT=postgres; skipping.`);
    return null;
  }
  if (!LOCAL_HOSTS.includes(env["DB_IP"] ?? "")) {
    console.warn(`${suite} only run against a local database; skipping.`);
    return null;
  }

  const models = Object.values(sequelizeModels).filter(
    (m) => typeof m === "function" && m.prototype instanceof Model
  ) as ModelCtor[];

  return new Sequelize({
    dialect: "postgres",
    host: env["DB_IP"],
    port: Number(env["DB_PORT"] ?? 5432),
    username: env["DB_USER"],
    password: env["DB_PASSWORD"],
    database: env["DB_DATABASE"],
    logging: false,
    models,
  });
}
