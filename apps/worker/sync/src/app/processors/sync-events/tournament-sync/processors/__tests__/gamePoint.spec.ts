import { Game, Player } from "@badman/backend-database";
import { PointsService } from "@badman/backend-ranking";
import { TournamentSyncPointProcessor } from "../gamePoint";

/**
 * The sync's points step reads a game's players the same way as the points worker: deleted
 * players included, so a game's points do not change between a sync run and a recalculation
 * (BAD-475).
 */
describe("TournamentSyncPointProcessor", () => {
  afterEach(() => jest.restoreAllMocks());

  it("includes deleted players when it reads the games", async () => {
    const findAll = jest.spyOn(Game, "findAll").mockResolvedValue([]);
    const subEvent = {
      getRankingGroups: jest.fn().mockResolvedValue([{ rankingSystems: [{ id: "system-1" }] }]),
      getDrawTournaments: jest.fn().mockResolvedValue([{ id: "draw-1" }]),
    };
    const processor = new TournamentSyncPointProcessor({
      createRankingPointforGame: jest.fn(),
    } as unknown as PointsService);
    processor.event = {
      getSubEventTournaments: jest.fn().mockResolvedValue([subEvent]),
    } as never;

    await processor.process();

    const include = findAll.mock.calls[0][0]?.include as { model: unknown; paranoid?: boolean }[];
    expect(include.find((i) => i.model === Player)).toEqual(
      expect.objectContaining({ paranoid: false })
    );
  });
});
