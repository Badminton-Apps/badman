import { moduleControllers } from "../../../jest.module-controllers";
import { RankingController, UploadRankingController } from "./controllers";
import { RankingRoutesModule } from "./ranking-routes.module";
import { RankingModule } from "./ranking.module";

/**
 * The ranking and sync workers load RankingModule for its services, and they
 * do not run the API's authorization guards. The routes live in
 * RankingRoutesModule, which only the API loads (BAD-489).
 */
describe("ranking modules", () => {
  it("RankingModule registers no routes, also not through its imports", async () => {
    expect(await moduleControllers(RankingModule)).toEqual([]);
  });

  it("RankingRoutesModule registers the upload and export routes", async () => {
    expect(await moduleControllers(RankingRoutesModule)).toEqual(
      expect.arrayContaining([UploadRankingController, RankingController])
    );
  });
});
