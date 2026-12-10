import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { AssemblyController } from "./pdf.controller";

describe("AssemblyController — declared authorization (BAD-468)", () => {
  it("teamAssembly needs a logged-in player", async () => {
    await expect(
      authorizationOutcome(AssemblyController, "teamAssembly", { http: true })
    ).resolves.toBe("UNAUTHENTICATED");
    await expect(
      authorizationOutcome(AssemblyController, "teamAssembly", { http: true, user: testPlayer([]) })
    ).resolves.toBe("allowed");
  });
});
