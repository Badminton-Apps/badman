import { Team } from "@badman/backend-database";
import { Permission } from "../permissions";
import { clubClaim, globalClaim, selfPlayer, teamClaim } from "./helpers";
import { PolicyContext, PolicyUser } from "./policy";

function user(permissions: string[], id = "player-1"): PolicyUser {
  return {
    id,
    hasAnyPermission: jest.fn(async (required: string[]) =>
      required.some((p) => permissions.includes(p))
    ),
  };
}

function context<TArgs>(args: TArgs, policyUser?: PolicyUser): PolicyContext<TArgs> {
  return { user: policyUser, args, loaded: new Map() };
}

describe("policy helpers", () => {
  afterEach(() => jest.restoreAllMocks());

  describe("globalClaim", () => {
    it("grants a user who holds the claim", async () => {
      await expect(
        globalClaim(Permission.EditFaq).can(context({}, user(["edit:faq"])))
      ).resolves.toBe(true);
    });

    it("refuses a user without the claim", async () => {
      await expect(
        globalClaim(Permission.EditFaq).can(context({}, user(["add:faq"])))
      ).resolves.toBe(false);
    });

    it("refuses a scoped claim with the same name", async () => {
      await expect(
        globalClaim(Permission.EditFaq).can(context({}, user(["club-1_edit:faq"])))
      ).resolves.toBe(false);
    });

    it("refuses an anonymous caller", async () => {
      await expect(globalClaim(Permission.EditFaq).can(context({}))).resolves.toBe(false);
    });
  });

  describe("clubClaim", () => {
    const policy = clubClaim(Permission.EditClub, (args: { clubId?: string }) => args.clubId);

    it("grants a role claim for that club", async () => {
      await expect(
        policy.can(context({ clubId: "club-1" }, user(["club-1_edit:club"])))
      ).resolves.toBe(true);
    });

    it("refuses a role claim for another club", async () => {
      await expect(
        policy.can(context({ clubId: "club-1" }, user(["club-2_edit:club"])))
      ).resolves.toBe(false);
    });

    it("refuses the bare claim name, which a club role never produces", async () => {
      await expect(policy.can(context({ clubId: "club-1" }, user(["edit:club"])))).resolves.toBe(
        false
      );
    });

    it("refuses when the scope cannot be determined", async () => {
      await expect(policy.can(context({}, user(["undefined_edit:club"])))).resolves.toBe(false);
    });

    it("accepts an async scope loader", async () => {
      const asyncPolicy = clubClaim(
        Permission.EditClub,
        async (args: { clubId: string }) => args.clubId
      );
      await expect(
        asyncPolicy.can(context({ clubId: "club-1" }, user(["club-1_edit:club"])))
      ).resolves.toBe(true);
    });
  });

  describe("teamClaim", () => {
    const policy = teamClaim(Permission.EditTeam, (args: { teamId: string }) => args.teamId);

    it("grants the claim of the team's club and caches the team", async () => {
      const findByPk = jest
        .spyOn(Team, "findByPk")
        .mockResolvedValue({ id: "team-1", clubId: "club-1" } as Team);
      const ctx = context({ teamId: "team-1" }, user(["club-1_edit:team"]));

      await expect(policy.can(ctx)).resolves.toBe(true);
      await expect(policy.can(ctx)).resolves.toBe(true);

      expect(findByPk).toHaveBeenCalledTimes(1);
      expect(ctx.loaded.get("Team:team-1")).toEqual({ id: "team-1", clubId: "club-1" });
    });

    it("refuses the claim of another club", async () => {
      jest.spyOn(Team, "findByPk").mockResolvedValue({ id: "team-1", clubId: "club-1" } as Team);
      await expect(
        policy.can(context({ teamId: "team-1" }, user(["club-2_edit:team"])))
      ).resolves.toBe(false);
    });

    it("refuses an unknown team", async () => {
      jest.spyOn(Team, "findByPk").mockResolvedValue(null);
      await expect(
        policy.can(context({ teamId: "missing" }, user(["undefined_edit:team"])))
      ).resolves.toBe(false);
    });
  });

  describe("selfPlayer", () => {
    const policy = selfPlayer((args: { playerId: string }) => args.playerId);

    it("grants the player themselves", async () => {
      await expect(
        policy.can(context({ playerId: "player-1" }, user([], "player-1")))
      ).resolves.toBe(true);
    });

    it("refuses another player", async () => {
      await expect(
        policy.can(context({ playerId: "player-2" }, user([], "player-1")))
      ).resolves.toBe(false);
    });

    it("refuses an anonymous caller", async () => {
      await expect(policy.can(context({ playerId: "player-1" }))).resolves.toBe(false);
    });
  });

  it("names every policy for error reporting", () => {
    expect(globalClaim(Permission.EditFaq).name).toBe("globalClaim(edit:faq)");
    expect(clubClaim(Permission.EditClub, () => "x").name).toBe("clubClaim(edit:club)");
    expect(teamClaim(Permission.EditTeam, () => "x").name).toBe("teamClaim(edit:team)");
    expect(selfPlayer(() => "x").name).toBe("selfPlayer");
  });
});
