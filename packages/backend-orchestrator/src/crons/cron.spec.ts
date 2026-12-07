import { CronJob, RankingSystem } from "@badman/backend-database";
import { RankingSystems } from "@badman/utils";
import { CronService } from "./cron";

/**
 * The "Update Ranking" job never runs for the system the ranking sync fills
 * from the federation's publications (BAD-405, Badminton Vlaanderen S3-V2).
 */
describe("CronService ranking jobs (BAD-405)", () => {
  const service = new CronService({} as never, {} as never, {} as never, {} as never);
  const queueJobsForSystems = (jobs: CronJob[]) =>
    (
      service as unknown as { _queueJobsForSystems: (jobs: CronJob[]) => Promise<void> }
    )._queueJobsForSystems(jobs);

  const federation = {
    id: "system-1",
    name: "BBF Rating",
    rankingSystem: RankingSystems.VISUAL,
    calculateUpdates: true,
  };
  const ownSystem = {
    id: "system-2",
    name: "Simulation",
    rankingSystem: RankingSystems.BVL,
    calculateUpdates: true,
  };

  afterEach(() => jest.restoreAllMocks());

  it("creates the job inactive for a federation system and active for its own", async () => {
    jest.spyOn(RankingSystem, "findAll").mockResolvedValue([federation, ownSystem] as never);
    const findOrCreate = jest
      .spyOn(CronJob, "findOrCreate")
      .mockImplementation(
        async (options) => [{ ...options.defaults } as unknown as CronJob, true] as never
      );
    jest.spyOn(CronJob, "destroy").mockResolvedValue(0);
    const jobs: CronJob[] = [];

    await queueJobsForSystems(jobs);

    const active = Object.fromEntries(
      findOrCreate.mock.calls.map(([options]) => [options.defaults?.name, options.defaults?.active])
    );
    expect(active).toEqual({
      "Update Ranking BBF Rating": false,
      "Update Ranking Simulation": true,
    });
    expect(jobs.map((j) => j.name)).toEqual(["Update Ranking Simulation"]);
  });

  it("switches off an existing job for a federation system and does not schedule it", async () => {
    jest.spyOn(RankingSystem, "findAll").mockResolvedValue([federation] as never);
    jest.spyOn(CronJob, "destroy").mockResolvedValue(0);
    const existing = {
      name: "Update Ranking BBF Rating",
      active: true,
      save: jest.fn(),
    } as unknown as CronJob;
    const jobs = [existing];

    await queueJobsForSystems(jobs);

    expect(existing.active).toBe(false);
    expect(existing.save).toHaveBeenCalled();
    expect(jobs).toEqual([]);
  });
});
