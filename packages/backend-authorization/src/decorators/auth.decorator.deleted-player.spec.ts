import "reflect-metadata";
import * as db from "@badman/backend-database";
import { Player } from "@badman/backend-database";
import { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { TokenVerifier } from "../services/token-verifier.service";
import { AUTH_PAYLOAD_KEY } from "../utils";
import { PermGuard } from "./auth.decorator";

/**
 * A soft-deleted player keeps their login, claims and roles (BAD-475). They must not act as
 * that player: the guard's lookup by login is paranoid, so a deleted player gets no
 * request.user and the login is handled like one without a player. A real model on SQLite, so
 * a `paranoid: false` added to the lookup fails this test. The token check itself is stubbed:
 * TokenVerifier has its own spec.
 */
describe("PermGuard with a soft-deleted player (BAD-475)", () => {
  let sequelize: Sequelize;
  let guard: PermGuard;

  beforeAll(async () => {
    const models = Object.values(db).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });

    // The stub treats the bearer token as the login's sub.
    const tokens = { verify: async (token: string) => ({ sub: token }) } as unknown as TokenVerifier;
    guard = new PermGuard(new Reflector(), tokens);
  });

  afterAll(() => sequelize.close());

  const loginAs = async (sub: string) => {
    const request: Record<string, unknown> = { headers: { authorization: `Bearer ${sub}` } };
    const context = {
      getType: () => "http",
      getHandler: () => () => true,
      getClass: () => class {},
      getArgs: () => [request, {}, () => undefined],
      getArgByIndex: (i: number) => [request, {}, () => undefined][i],
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    await expect(guard.canActivate(context)).resolves.toBe(true);
    return request;
  };

  it("resolves an active player's login to the player", async () => {
    const player = await Player.create({ firstName: "Ann", lastName: "Smash", sub: "auth0|ann" });

    const request = await loginAs("auth0|ann");

    expect((request["user"] as Player | undefined)?.id).toBe(player.id);
  });

  it("gives a soft-deleted player's login no user", async () => {
    const player = await Player.create({ firstName: "Bea", lastName: "Smash", sub: "auth0|bea" });
    await player.destroy();

    const request = await loginAs("auth0|bea");

    expect(request["user"]).toBeUndefined();
    expect(request[AUTH_PAYLOAD_KEY]).toEqual(expect.objectContaining({ sub: "auth0|bea" }));
  });
});
