import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { RankingController } from "./ranking.controller";

describe("RankingController — declared authorization (BAD-483)", () => {
  it.each(["export", "exportVisual", "exportNotVisual"] as const)(
    "%s needs edit:ranking",
    async (method) => {
      await expect(authorizationOutcome(RankingController, method, { http: true })).resolves.toBe(
        "UNAUTHENTICATED"
      );
      await expect(
        authorizationOutcome(RankingController, method, { http: true, user: testPlayer([]) })
      ).resolves.toBe("PERMISSION_DENIED");
      await expect(
        authorizationOutcome(RankingController, method, {
          http: true,
          user: testPlayer(["edit:ranking"]),
        })
      ).resolves.toBe("allowed");
    }
  );
});
