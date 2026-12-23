import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { UploadRankingController } from "./upload.controller";

describe("UploadRankingController — declared authorization (BAD-468)", () => {
  it.each(["preview", "process"] as const)("%s needs edit:ranking", async (method) => {
    await expect(
      authorizationOutcome(UploadRankingController, method, { http: true })
    ).resolves.toBe("UNAUTHENTICATED");
    await expect(
      authorizationOutcome(UploadRankingController, method, { http: true, user: testPlayer([]) })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(UploadRankingController, method, {
        http: true,
        user: testPlayer(["edit:ranking"]),
      })
    ).resolves.toBe("allowed");
  });
});
