import {
  ALL_PERMISSIONS,
  assertPermission,
  clubPermission,
  competitionPermission,
  globalPermission,
  isCatalogPermission,
  linkPermission,
  Permission,
  PermissionClaim,
} from "../permissions";
import { clubClaim, globalClaim, teamClaim } from "../policies";

describe("permission catalog", () => {
  it("lists every claim once by name and type", () => {
    const keys = ALL_PERMISSIONS.map((p) => `${p.type}:${p.name}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("uses the claim name format verb:object", () => {
    for (const permission of ALL_PERMISSIONS) {
      expect(permission.name).toMatch(/^[a-z]+(-[a-z]+)*:[a-z]+(-[a-z]+)*$/);
    }
  });

  it("is frozen", () => {
    expect(Object.isFrozen(Permission)).toBe(true);
    expect(Object.isFrozen(Permission.EditFaq)).toBe(true);
  });

  it("builds the permission strings players hold", () => {
    expect(globalPermission(Permission.EditFaq)).toBe("edit:faq");
    expect(clubPermission("club-1", Permission.EditClub)).toBe("club-1_edit:club");
    expect(clubPermission("club-1", Permission.EditTeam)).toBe("club-1_edit:team");
    expect(competitionPermission("event-1", Permission.ViewEnrollmentCompetitionForEvent)).toBe(
      "event-1_view:enrollment-competition"
    );
  });

  it("prefixes any claim with the role link", () => {
    expect(linkPermission("event-1", Permission.EditRole)).toBe("event-1_edit:role");
    expect(linkPermission("event-1", Permission.EditCompetition)).toBe("event-1_edit:competition");
    expect(() => linkPermission("event-1", "edit:role" as never)).toThrow(/claim catalog/);
  });

  it("refuses a club claim as a competition permission", () => {
    const club = Permission.EditClub as unknown as PermissionClaim<"competition">;
    expect(() => competitionPermission("event-1", club)).toThrow(/expected competition/);
  });

  describe("assertPermission", () => {
    it("accepts a constant of an expected type", () => {
      expect(() => assertPermission(Permission.EditClub, ["club"])).not.toThrow();
    });

    it("rejects a plain string", () => {
      expect(() => assertPermission("edit:faq", ["global"])).toThrow(/claim catalog/);
    });

    it("rejects a look-alike object", () => {
      const lookAlike = { name: "edit:faq", type: "global" };
      expect(isCatalogPermission(lookAlike)).toBe(false);
      expect(() => assertPermission(lookAlike, ["global"])).toThrow(/claim catalog/);
    });

    it("rejects a constant of another claim type", () => {
      expect(() => assertPermission(Permission.EditClub, ["global"])).toThrow(
        "edit:club is a club claim; expected global"
      );
    });
  });

  describe("policy helpers", () => {
    it("refuse a string permission", () => {
      const asString = "edit:faq" as unknown as PermissionClaim<"global">;
      expect(() => globalClaim(asString)).toThrow(/claim catalog/);
    });

    it("refuse a club claim as a global policy", () => {
      const club = Permission.EditClub as unknown as PermissionClaim<"global">;
      expect(() => globalClaim(club)).toThrow(/expected global/);
    });

    it("refuse a global claim as a club or team policy", () => {
      const global = Permission.EditAnyClub as unknown as PermissionClaim<"club">;
      expect(() => clubClaim(global, () => "club-1")).toThrow(/expected club or team/);
      expect(() => teamClaim(global, () => "team-1")).toThrow(/expected club or team/);
    });
  });
});
