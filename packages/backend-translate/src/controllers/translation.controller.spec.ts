import { authorizationOutcome } from "@badman/backend-authorization";
import { TranslateController } from "./translation.controller";

describe("TranslateController — declared authorization (BAD-468)", () => {
  it.each(["translations", "allTranslations"] as const)("%s is public", async (method) => {
    await expect(authorizationOutcome(TranslateController, method, { http: true })).resolves.toBe(
      "allowed"
    );
  });
});
