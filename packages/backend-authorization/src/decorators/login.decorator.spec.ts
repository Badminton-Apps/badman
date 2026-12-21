import { currentLoginOf } from "./login.decorator";

describe("currentLoginOf", () => {
  const headers = { authorization: "Bearer token-1" };

  it("returns the login of a token without a linked player", () => {
    expect(currentLoginOf({ user: { sub: "auth0|1" }, headers })).toEqual({
      sub: "auth0|1",
      accessToken: "token-1",
      player: undefined,
    });
  });

  it("includes the linked player", () => {
    const player = { id: "p1", sub: "auth0|1" };
    expect(currentLoginOf({ user: player, headers })?.player).toBe(player);
  });

  it("returns undefined without a validated login or bearer token", () => {
    expect(currentLoginOf({ headers })).toBeUndefined();
    expect(currentLoginOf({ user: { sub: "auth0|1" }, headers: {} })).toBeUndefined();
    expect(
      currentLoginOf({ user: { sub: "auth0|1" }, headers: { authorization: "Basic x" } })
    ).toBeUndefined();
  });
});
