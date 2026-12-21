import { RankingSystem } from "@badman/backend-database";
import { RankingSystems } from "@badman/utils";
import { CalculationService } from "./calculation.service";

/**
 * Badman's own ranking calculation never writes places into the system the
 * ranking sync fills from the federation's publications (BAD-405, Badminton
 * Vlaanderen S3-V1/V2: toernooi.nl is the only source of truth). Points are
 * Badman's own and can still be calculated.
 */
describe("CalculationService.updateRanking (BAD-405)", () => {
  const pointsService = { createRankingPointsForPeriod: jest.fn() };
  const placeService = { createUpdateRanking: jest.fn() };
  const service = new CalculationService(pointsService as never, placeService as never);

  // One weekly period: 2 to 9 November 2026, an evaluation week.
  const systemOf = (rankingSystem: RankingSystems) =>
    ({
      name: "a system",
      rankingSystem,
      save: jest.fn(),
      calculationLastUpdate: new Date("2026-11-01T23:00:00.000Z"),
      calculationIntervalAmount: 1,
      calculationIntervalUnit: "weeks",
      calculationDayOfWeek: 1,
      updateIntervalAmount: 1,
      updateIntervalUnit: "months",
      updateDayOfWeek: 1,
      periodAmount: 52,
      periodUnit: "weeks",
    }) as unknown as RankingSystem;
  const toDate = new Date("2026-11-10T12:00:00.000Z");

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it("calculates only points for a system copied from the federation", async () => {
    await service.updateRanking(systemOf(RankingSystems.VISUAL), { toDate });

    expect(pointsService.createRankingPointsForPeriod).toHaveBeenCalled();
    expect(placeService.createUpdateRanking).not.toHaveBeenCalled();
  });

  it("calculates places for a system of its own", async () => {
    await service.updateRanking(systemOf(RankingSystems.BVL), { toDate });

    expect(pointsService.createRankingPointsForPeriod).toHaveBeenCalled();
    expect(placeService.createUpdateRanking).toHaveBeenCalled();
  });

  it("does nothing for a federation system when only places were asked", async () => {
    const system = systemOf(RankingSystems.VISUAL);

    await service.updateRanking(system, { toDate, calculatePoints: false });

    expect(system.save).not.toHaveBeenCalled();
    expect(pointsService.createRankingPointsForPeriod).not.toHaveBeenCalled();
    expect(placeService.createUpdateRanking).not.toHaveBeenCalled();
  });

  it("looks the system up by id", async () => {
    const system = systemOf(RankingSystems.VISUAL);
    jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(system);

    await service.updateRanking("system-1", { toDate, calculatePoints: false });

    expect(RankingSystem.findByPk).toHaveBeenCalledWith("system-1", expect.anything());
    expect(placeService.createUpdateRanking).not.toHaveBeenCalled();
  });
});
