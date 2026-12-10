import { authorizationOutcome } from "@badman/backend-authorization";
import { AppController } from "./app.controller";
import versionPackage from "../../version.json";

describe("AppController", () => {
  describe("getVersion", () => {
    it("reports the version baked into the build", () => {
      // getVersion has no runtime dependencies, so the injected collaborators
      // are irrelevant here — pass nulls and assert the pure response shape.
      const controller = new AppController(
        null as never,
        null as never,
        null as never,
        null as never
      );

      expect(controller.getVersion()).toEqual({ version: versionPackage.version });
    });
  });
});

describe("AppController — declared authorization (BAD-468)", () => {
  it.each(["getVersion"] as const)("%s is public", async (method) => {
    await expect(authorizationOutcome(AppController, method, { http: true })).resolves.toBe(
      "allowed"
    );
  });
});
