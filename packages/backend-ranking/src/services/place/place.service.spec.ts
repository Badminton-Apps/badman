import { RankingPlace, RankingSystem } from "@badman/backend-database";
import { RankingSystems } from "@badman/utils";
import { PlaceService } from "./place.service";

/**
 * Calculating places deletes the places of a date and writes new ones: never
 * in the system the ranking sync fills from the federation's publications
 * (BAD-405, Badminton Vlaanderen S3-V2).
 */
describe("PlaceService.createUpdateRanking (BAD-405)", () => {
  const queue = { add: jest.fn() };
  const service = new PlaceService(queue as never, {} as never);

  afterEach(() => jest.restoreAllMocks());

  it("refuses a system copied from the federation before deleting anything", async () => {
    const destroy = jest.spyOn(RankingPlace, "destroy").mockResolvedValue(0);
    const count = jest.spyOn(RankingPlace, "count").mockResolvedValue(10 as never);
    const system = { id: "system-1", name: "BBF Rating", rankingSystem: RankingSystems.VISUAL };

    await expect(
      service.createUpdateRanking({
        system: system as unknown as RankingSystem,
        calcDate: "2026-11-02",
      })
    ).rejects.toThrow("federation");
    expect(count).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("goes ahead for a system of its own", async () => {
    const count = jest.spyOn(RankingPlace, "count").mockResolvedValue(0 as never);
    jest
      .spyOn(service as unknown as { _getPlayers: () => Promise<unknown[]> }, "_getPlayers")
      .mockResolvedValue([]);
    const system = {
      id: "system-2",
      name: "Simulation",
      rankingSystem: RankingSystems.BVL,
      save: jest.fn(),
    };

    await service.createUpdateRanking({
      system: system as unknown as RankingSystem,
      calcDate: "2026-11-02",
    });
    expect(count).toHaveBeenCalled();
    expect(system.save).toHaveBeenCalled();
  });
});
