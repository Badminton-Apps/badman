import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ConfigType } from "@badman/utils";
import { SequelizeConfigProvider } from "./config";

/**
 * Connection pool settings (BAD-413, specs/040-s2-slow-queries research P1).
 * Sequelize's defaults close idle connections after 10 seconds, so after a quiet
 * moment every request pays for a new connection (73 ms with SSL in production).
 */
describe("SequelizeConfigProvider", () => {
  const postgres = {
    NODE_ENV: "staging",
    DB_DIALECT: "postgres",
    DB_IP: "db.internal",
    DB_PORT: "5432",
    DB_USER: "badman",
    DB_PASSWORD: "s3cret-password",
    DB_DATABASE: "badman",
  };

  const optionsFor = (env: Record<string, unknown>) => {
    const config = { get: (key: string) => env[key] } as unknown as ConfigService<ConfigType>;
    return new SequelizeConfigProvider(config).createSequelizeOptions();
  };

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    jest.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it("keeps idle connections for a minute by default and Sequelize's default max of 5", async () => {
    const options = await optionsFor(postgres);

    expect(options.pool).toEqual({ max: 5, min: 0, idle: 60_000, acquire: 60_000 });
  });

  it("takes the pool settings from configuration", async () => {
    // Environment variables arrive as strings.
    const options = await optionsFor({
      ...postgres,
      DB_POOL_MAX: "15",
      DB_POOL_MIN: "2",
      DB_POOL_IDLE_MS: "30000",
      DB_POOL_ACQUIRE_MS: "20000",
    });

    expect(options.pool).toEqual({ max: 15, min: 2, idle: 30_000, acquire: 20_000 });
  });

  it("takes numbers too, as configuration delivers them after validation", async () => {
    const options = await optionsFor({ ...postgres, DB_POOL_MAX: 10, DB_POOL_MIN: 0 });

    expect(options.pool).toMatchObject({ max: 10, min: 0 });
  });

  it("uses the default for a blank value", async () => {
    const options = await optionsFor({ ...postgres, DB_POOL_MAX: "" });

    expect(options.pool).toMatchObject({ max: 5 });
  });

  it("never keeps more idle connections than the maximum, and says so", async () => {
    const options = await optionsFor({ ...postgres, DB_POOL_MAX: "3", DB_POOL_MIN: "10" });

    expect(options.pool).toMatchObject({ max: 3, min: 3 });
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      "DB_POOL_MIN (10) is above DB_POOL_MAX (3); using 3"
    );
  });

  it("sets no pool for SQLite", async () => {
    const options = await optionsFor({ NODE_ENV: "test", DB_DIALECT: "sqlite" });

    expect(options.pool).toBeUndefined();
  });

  it("does not log the database password", async () => {
    await optionsFor(postgres);

    const logged = JSON.stringify([
      ...(Logger.prototype.log as jest.Mock).mock.calls,
      ...(Logger.prototype.debug as jest.Mock).mock.calls,
      ...(console.log as jest.Mock).mock.calls,
    ]);
    expect(logged).not.toContain("s3cret-password");
  });
});
