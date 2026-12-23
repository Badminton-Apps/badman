import { currentLoginOf } from "./login.decorator";

describe("currentLoginOf", () => {
  const headers = { authorization: "Bearer token-1" };
  const authPayload = { sub: "auth0|1" };

  it("returns the login of a token without a linked player", () => {
    expect(currentLoginOf({ authPayload, headers })).toEqual({
      sub: "auth0|1",
      accessToken: "token-1",
      player: undefined,
    });
  });

  it("includes the linked player", () => {
    const player = { id: "p1", sub: "auth0|1" };
    expect(currentLoginOf({ user: player, authPayload, headers })?.player).toBe(player);
  });

  it("returns undefined without a validated login or bearer token", () => {
    expect(currentLoginOf({ headers })).toBeUndefined();
    expect(currentLoginOf({ authPayload, headers: {} })).toBeUndefined();
    expect(currentLoginOf({ authPayload, headers: { authorization: "Basic x" } })).toBeUndefined();
  });

  it("does not take the login from the request user (BAD-471)", () => {
    // Only PermGuard's validated payload counts; a user object alone is not a login.
    expect(currentLoginOf({ user: { sub: "auth0|1" }, headers })).toBeUndefined();
  });
});
