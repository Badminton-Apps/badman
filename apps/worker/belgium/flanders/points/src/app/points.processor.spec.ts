import { Game, RankingSystem } from "@badman/backend-database";
import { FailedJobReporter } from "@badman/backend-queue";
import { PointProcessor } from "./points.processor";

describe("PointProcessor", () => {
  afterEach(() => jest.restoreAllMocks());

  it("reports the failed jobs of the points queue (spec 041, FR-032)", () => {
    expect(new PointProcessor({} as never)).toBeInstanceOf(FailedJobReporter);
  });

  it("also calculates a game of a removed event (BAD-506)", async () => {
    const game = { id: "game-1" } as Game;
    const system = { id: "system-1" } as RankingSystem;
    const findGame = jest.spyOn(Game, "findByPk").mockResolvedValue(game);
    jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(system);
    const pointService = { createRankingPointforGame: jest.fn() };

    await new PointProcessor(pointService as never).calulatePlace({
      data: { gameId: "game-1", systemId: "system-1" },
    } as never);

    // A hidden game keeps its points, so it is found too.
    expect(findGame).toHaveBeenCalledWith("game-1", expect.objectContaining({ paranoid: false }));
    expect(pointService.createRankingPointforGame).toHaveBeenCalledWith(system, game, {});
  });
});
