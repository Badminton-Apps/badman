import { FailedJobReporter } from "@badman/backend-queue";
import { PlacesProcessor } from "./places.processor";

describe("PlacesProcessor", () => {
  it("reports the failed jobs of the places queue (spec 041, FR-032)", () => {
    expect(new PlacesProcessor({} as never)).toBeInstanceOf(FailedJobReporter);
  });
});
