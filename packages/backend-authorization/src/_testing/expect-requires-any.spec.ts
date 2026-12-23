import { Authorize, Public } from "../decorators/authorize.decorator";
import { Permission } from "../permissions";
import { globalClaim } from "../policies";
import { expectRequiresAny } from "./expect-requires-any";

class Target {
  @Authorize(globalClaim(Permission.SyncTournament), globalClaim(Permission.SyncCompetition))
  sync() {
    return true;
  }

  @Public()
  read() {
    return true;
  }
}

describe("expectRequiresAny", () => {
  it("passes when the marker requires any one of the permissions", async () => {
    await expect(
      expectRequiresAny(Target, "sync", ["sync:tournament", "sync:competition"], {
        refused: ["edit:competition"],
      })
    ).resolves.toBeUndefined();
  });

  it("fails when a listed permission is not enough", async () => {
    await expect(expectRequiresAny(Target, "sync", ["edit:faq"])).rejects.toThrow(
      "Target.sync: edit:faq: expected allowed, got PERMISSION_DENIED"
    );
  });

  it("fails when a refused permission is let in", async () => {
    await expect(
      expectRequiresAny(Target, "sync", ["sync:tournament"], { refused: ["sync:competition"] })
    ).rejects.toThrow("only sync:competition: expected PERMISSION_DENIED, got allowed");
  });

  it("fails for a public operation", async () => {
    await expect(expectRequiresAny(Target, "read", ["edit:faq"])).rejects.toThrow(
      "anonymous: expected UNAUTHENTICATED, got allowed"
    );
  });
});
