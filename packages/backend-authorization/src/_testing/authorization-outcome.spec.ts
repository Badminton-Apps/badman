import { Authenticated, Authorize, Public } from "../decorators/authorize.decorator";
import { Permission } from "../permissions";
import { globalClaim } from "../policies";
import { authorizationOutcome, testPlayer } from "./authorization-outcome";

class FaqLikeResolver {
  @Authorize(globalClaim(Permission.AddFaq))
  create() {
    return true;
  }

  @Public()
  read() {
    return true;
  }

  @Authenticated()
  claim() {
    return true;
  }

  unmarked() {
    return true;
  }
}

class ExportLikeController {
  @Authorize(globalClaim(Permission.ExportTeamsCompetition))
  teams() {
    return true;
  }
}

describe("authorizationOutcome", () => {
  it("reports UNAUTHENTICATED for an anonymous caller", async () => {
    await expect(authorizationOutcome(FaqLikeResolver, "create", {})).resolves.toBe(
      "UNAUTHENTICATED"
    );
  });

  it("reports PERMISSION_DENIED for a player without the claim", async () => {
    await expect(
      authorizationOutcome(FaqLikeResolver, "create", { user: testPlayer([]) })
    ).resolves.toBe("PERMISSION_DENIED");
  });

  it("reports allowed for a player with the claim", async () => {
    await expect(
      authorizationOutcome(FaqLikeResolver, "create", { user: testPlayer(["add:faq"]) })
    ).resolves.toBe("allowed");
  });

  it("models a login without a player through `login` (BAD-471)", async () => {
    await expect(
      authorizationOutcome(FaqLikeResolver, "claim", { login: "auth0|new" })
    ).resolves.toBe("allowed");
    await expect(authorizationOutcome(FaqLikeResolver, "claim", {})).resolves.toBe(
      "UNAUTHENTICATED"
    );
    await expect(
      authorizationOutcome(FaqLikeResolver, "create", { login: "auth0|new" })
    ).resolves.toBe("UNAUTHENTICATED");
  });

  it("reports allowed for a public operation", async () => {
    await expect(authorizationOutcome(FaqLikeResolver, "read", {})).resolves.toBe("allowed");
  });

  it("throws for a handler without a marker", async () => {
    await expect(authorizationOutcome(FaqLikeResolver, "unmarked", {})).rejects.toThrow(
      "FaqLikeResolver.unmarked has no authorization marker"
    );
  });

  it("checks REST handlers through an HTTP context", async () => {
    await expect(
      authorizationOutcome(ExportLikeController, "teams", { user: testPlayer([]), http: true })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(ExportLikeController, "teams", {
        user: testPlayer(["export-teams:competition"]),
        http: true,
      })
    ).resolves.toBe("allowed");
  });
});
