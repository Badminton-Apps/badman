import { Permission, PermissionClaim } from "../permissions";
import { forClub, forLink, holds } from "./holds";

const user = (permissions: string[]) => ({
  id: "player-1",
  hasAnyPermission: jest.fn(async (required: string[]) =>
    required.some((p) => permissions.includes(p))
  ),
});

describe("holds", () => {
  it("passes on a global permission the caller holds", async () => {
    await expect(holds(user(["edit:faq"]), Permission.EditFaq)).resolves.toBe(true);
  });

  it("passes on a club permission through that club's role only", async () => {
    const caller = user(["club-1_edit:club"]);
    await expect(holds(caller, forClub("club-1", Permission.EditClub))).resolves.toBe(true);
    await expect(holds(caller, forClub("club-2", Permission.EditClub))).resolves.toBe(false);
  });

  it("asks once, for all grants together", async () => {
    const caller = user([]);
    await holds(caller, Permission.EditAnyClub, forClub("club-1", Permission.EditClub));
    expect(caller.hasAnyPermission).toHaveBeenCalledTimes(1);
    expect(caller.hasAnyPermission).toHaveBeenCalledWith(["edit-any:club", "club-1_edit:club"]);
  });

  it("grants nothing for a missing club", async () => {
    const caller = user(["undefined_edit:club"]);
    await expect(holds(caller, forClub(undefined, Permission.EditClub))).resolves.toBe(false);
    expect(caller.hasAnyPermission).not.toHaveBeenCalled();
  });

  it("passes on any claim through the role linked to an entity", async () => {
    const caller = user(["event-1_edit:role", "event-1_edit:competition"]);
    await expect(holds(caller, forLink("event-1", Permission.EditRole))).resolves.toBe(true);
    await expect(holds(caller, forLink("event-1", Permission.EditCompetition))).resolves.toBe(true);
    await expect(holds(caller, forLink("event-2", Permission.EditRole))).resolves.toBe(false);
    await expect(holds(caller, forLink(null, Permission.EditRole))).resolves.toBe(false);
  });

  it("refuses anonymous callers", async () => {
    await expect(holds(null, Permission.EditFaq)).resolves.toBe(false);
    await expect(holds({}, Permission.EditFaq)).resolves.toBe(false);
  });

  it("refuses a permission that is not a catalog constant of the right type", async () => {
    const global = Permission.EditAnyClub as unknown as PermissionClaim<"club">;
    expect(() => forClub("club-1", global)).toThrow(/expected club or team/);
    await expect(holds(user([]), "edit:faq" as never)).rejects.toThrow(/claim catalog/);
  });
});
