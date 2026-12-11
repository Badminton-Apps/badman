import { AnonymousUser, currentUserOf } from "./user.decorator";

describe("currentUserOf (BAD-471)", () => {
  const originalEnv = process.env["NODE_ENV"];

  afterEach(() => {
    process.env["NODE_ENV"] = originalEnv;
  });

  it("returns the player PermGuard put on the request", () => {
    const player = { id: "player-1", sub: "auth0|1" };
    expect(currentUserOf({ user: player })).toBe(player);
  });

  it("returns an AnonymousUser without a player", () => {
    expect(currentUserOf({})).toBeInstanceOf(AnonymousUser);
    expect(currentUserOf({ authPayload: { sub: "auth0|new" } })).toBeInstanceOf(AnonymousUser);
  });

  it.each(["development", "staging", "production", "test"])(
    "the anonymous user fails every permission check with NODE_ENV=%s",
    async (env) => {
      process.env["NODE_ENV"] = env;
      const user = currentUserOf({});
      await expect(user.hasAnyPermission(["edit-any:club"])).resolves.toBe(false);
      await expect(user.hasAllPermission(["edit-any:club"])).resolves.toBe(false);
    }
  );

  it("has no id, so checks on user.id treat it as not logged in", () => {
    expect(currentUserOf({}).id).toBeUndefined();
    expect(currentUserOf({}).toJSON()).toEqual({});
  });
});
