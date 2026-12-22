import { FailedJobReporter } from "@badman/backend-queue";
import { RankingProcessor } from "./update.processor";

describe("RankingProcessor", () => {
  it("reports the failed jobs of the ranking queue (spec 041, FR-032)", () => {
    expect(new RankingProcessor({} as never)).toBeInstanceOf(FailedJobReporter);
  });
});
