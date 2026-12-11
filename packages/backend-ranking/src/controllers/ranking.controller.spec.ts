import { GUARDS_METADATA } from "@nestjs/common/constants";
import { EditRankingGuard } from "../guards";
import { RankingController } from "./ranking.controller";

describe("RankingController", () => {
  it("guards every export with EditRankingGuard", () => {
    // The guard sits on the controller, so a route added later is covered too.
    expect(Reflect.getMetadata(GUARDS_METADATA, RankingController)).toEqual([EditRankingGuard]);
  });
});
