import { Game, Player } from "@badman/backend-database";
import { PointsService } from "@badman/backend-ranking";
import { CompetitionSyncPointProcessor } from "../gamePoints";

/**
 * The sync's points step reads a game's players the same way as the points worker: deleted
 * players included. Otherwise a game with a deleted player loses a player here, falls back to
 * other levels, and its points differ between a sync run and a recalculation (BAD-475).
 */
describe("CompetitionSyncPointProcessor", () => {
  afterEach(() => jest.restoreAllMocks());

  it("includes deleted players when it reads the games", async () => {
    const findAll = jest.spyOn(Game, "findAll").mockResolvedValue([]);
    const subEvent = {
      name: "Sub",
      getRankingGroups: jest.fn().mockResolvedValue([{ rankingSystems: [{ id: "system-1" }] }]),
      getDrawCompetitions: jest
        .fn()
        .mockResolvedValue([{ encounterCompetitions: [{ id: "encounter-1" }] }]),
    };
    const processor = new CompetitionSyncPointProcessor({
      createRankingPointforGame: jest.fn(),
    } as unknown as PointsService);
    processor.event = {
      getSubEventCompetitions: jest.fn().mockResolvedValue([subEvent]),
    } as never;

    await processor.process();

    const include = findAll.mock.calls[0][0]?.include as { model: unknown; paranoid?: boolean }[];
    expect(include.find((i) => i.model === Player)).toEqual(
      expect.objectContaining({ paranoid: false })
    );
  });
});
