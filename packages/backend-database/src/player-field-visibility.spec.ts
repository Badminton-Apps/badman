import {
  canSeePlayerAccount,
  canSeePlayerDetails,
  canSeePlayerSub,
  PlayerFieldViewer,
} from "./player-field-visibility";

const PLAYER_ID = "player-1";

const viewer = (id: string, permissions: string[] = []): PlayerFieldViewer => ({
  id,
  hasAnyPermission: jest.fn(async (required: string[]) =>
    required.some((permission) => permissions.includes(permission))
  ),
});

describe.each([
  [
    "canSeePlayerDetails",
    canSeePlayerDetails,
    ["details-any:player", `${PLAYER_ID}_details:player`],
  ],
  ["canSeePlayerAccount", canSeePlayerAccount, ["edit:claims"]],
  ["canSeePlayerSub", canSeePlayerSub, ["edit-any:player", `${PLAYER_ID}_edit:player`]],
] as const)("%s", (_name, rule, permissions) => {
  it.each([
    ["no viewer", undefined],
    ["a login without a player", { sub: "auth0|nobody" } as PlayerFieldViewer],
    ["a viewer without permission checks", { id: PLAYER_ID }],
  ])("refuses %s", async (_who, who) => {
    await expect(rule(who, PLAYER_ID)).resolves.toBe(false);
  });

  it("refuses when the row has no player id", async () => {
    await expect(rule(viewer("admin", [...permissions]), undefined)).resolves.toBe(false);
  });

  it("allows the player without a permission lookup", async () => {
    const self = viewer(PLAYER_ID);

    await expect(rule(self, PLAYER_ID)).resolves.toBe(true);
    expect(self.hasAnyPermission).not.toHaveBeenCalled();
  });

  it("refuses another player", async () => {
    await expect(rule(viewer("other"), PLAYER_ID)).resolves.toBe(false);
  });

  it.each(permissions)("allows a viewer with %s", async (permission) => {
    await expect(rule(viewer("admin", [permission]), PLAYER_ID)).resolves.toBe(true);
  });

  it("refuses a permission scoped to another player", async () => {
    const scoped = permissions.map((permission) => permission.replace(PLAYER_ID, "player-2"));
    const onlyScoped = scoped.filter((permission) => permission.startsWith("player-2"));

    await expect(rule(viewer("admin", onlyScoped), PLAYER_ID)).resolves.toBe(false);
  });
});
