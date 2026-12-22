import { FailedJobReporter } from "@badman/backend-queue";
import { PointProcessor } from "./points.processor";

describe("PointProcessor", () => {
  it("reports the failed jobs of the points queue (spec 041, FR-032)", () => {
    expect(new PointProcessor({} as never)).toBeInstanceOf(FailedJobReporter);
  });
});
