import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { ClubPlayerMembership, ProfileClaimRequest } from "@badman/backend-database";
import { ProfileClaimResolver } from "./profile-claim.resolver";

describe("ProfileClaimResolver authorization", () => {
  afterEach(() => jest.restoreAllMocks());

  describe("claimAccount", () => {
    it("refuses anonymous callers", async () => {
      await expect(authorizationOutcome(ProfileClaimResolver, "claimAccount", {})).resolves.toBe(
        "UNAUTHENTICATED"
      );
    });

    it("lets a login without a profile in", async () => {
      await expect(
        authorizationOutcome(ProfileClaimResolver, "claimAccount", { user: { sub: "auth0|new" } })
      ).resolves.toBe("allowed");
    });
  });

  describe("profileClaimRequests", () => {
    it("needs a linked player", async () => {
      await expect(
        authorizationOutcome(ProfileClaimResolver, "profileClaimRequests", {
          user: { sub: "auth0|new" },
        })
      ).resolves.toBe("UNAUTHENTICATED");
      await expect(
        authorizationOutcome(ProfileClaimResolver, "profileClaimRequests", { user: testPlayer([]) })
      ).resolves.toBe("allowed");
    });
  });

  describe("decideProfileClaimRequest", () => {
    const args = { id: "8b3e4f50-3c2d-4d9e-9fa0-2c3d4e5f6071", approve: true };

    beforeEach(() => {
      jest
        .spyOn(ProfileClaimRequest, "findByPk")
        .mockResolvedValue({ id: "r1", playerId: "p1" } as ProfileClaimRequest);
      jest
        .spyOn(ClubPlayerMembership, "findAll")
        .mockResolvedValue([{ clubId: "club-1" }] as ClubPlayerMembership[]);
    });

    it("refuses anonymous callers", async () => {
      await expect(
        authorizationOutcome(ProfileClaimResolver, "decideProfileClaimRequest", { args })
      ).resolves.toBe("UNAUTHENTICATED");
    });

    it("lets a global player admin decide", async () => {
      await expect(
        authorizationOutcome(ProfileClaimResolver, "decideProfileClaimRequest", {
          user: testPlayer(["edit-any:player"]),
          args,
        })
      ).resolves.toBe("allowed");
    });

    it("lets an admin of a club where the player is a confirmed, current member decide", async () => {
      await expect(
        authorizationOutcome(ProfileClaimResolver, "decideProfileClaimRequest", {
          user: testPlayer(["club-1_edit:club"]),
          args,
        })
      ).resolves.toBe("allowed");

      const where = (ClubPlayerMembership.findAll as jest.Mock).mock.calls[0][0].where;
      expect(where).toMatchObject({ playerId: "p1", confirmed: true });
    });

    it("refuses a club admin when the player has no confirmed, current membership", async () => {
      jest.spyOn(ClubPlayerMembership, "findAll").mockResolvedValue([]);

      await expect(
        authorizationOutcome(ProfileClaimResolver, "decideProfileClaimRequest", {
          user: testPlayer(["club-1_edit:club"]),
          args,
        })
      ).resolves.toBe("PERMISSION_DENIED");
    });

    it("refuses an admin of another club, or the bare club claim", async () => {
      for (const permissions of [["club-2_edit:club"], ["edit:club"]]) {
        await expect(
          authorizationOutcome(ProfileClaimResolver, "decideProfileClaimRequest", {
            user: testPlayer(permissions),
            args,
          })
        ).resolves.toBe("PERMISSION_DENIED");
      }
    });

    it("refuses a club admin when the request has no player", async () => {
      jest
        .spyOn(ProfileClaimRequest, "findByPk")
        .mockResolvedValue({ id: "r1", playerId: null } as ProfileClaimRequest);

      await expect(
        authorizationOutcome(ProfileClaimResolver, "decideProfileClaimRequest", {
          user: testPlayer(["club-1_edit:club"]),
          args,
        })
      ).resolves.toBe("PERMISSION_DENIED");
    });
  });
});
