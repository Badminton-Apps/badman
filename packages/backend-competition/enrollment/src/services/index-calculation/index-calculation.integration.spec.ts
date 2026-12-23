import {
  RANKING_LOOKUP_SEASON,
  RankingLookupFixture,
  connectRankingLookupDb,
  createRankingLookupFixture,
} from "@badman/backend-database";
import { Sequelize } from "sequelize-typescript";
import { IndexCalculationService } from "./index-calculation.service";

/**
 * Integration test (BAD-409): pins which ranking place the enrollment index
 * uses, against the dev Postgres. Rule since BAD-401: the newest update
 * publication of the given ranking system at or before 7 May of the season
 * (C320 art. 51§1).
 *
 * Opt-in: RUN_INTEGRATION_TESTS=1 with the docker dev database running.
 */
const sequelize: Sequelize | null = connectRankingLookupDb();
const describeOrSkip = sequelize ? describe : describe.skip;

describeOrSkip("IndexCalculationService ranking lookup (integration)", () => {
  let fixture: RankingLookupFixture;
  let singleFor: (playerId: string, systemId: string) => Promise<number | undefined>;

  beforeAll(async () => {
    fixture = await createRankingLookupFixture();
    const service = new IndexCalculationService();
    const fetchPlaceMap = (
      service as unknown as {
        fetchPlaceMap: (
          ids: string[],
          systemId: string,
          season: number
        ) => Promise<Map<string, { single: number }>>;
      }
    ).fetchPlaceMap.bind(service);

    singleFor = async (playerId, systemId) =>
      (await fetchPlaceMap([playerId], systemId, RANKING_LOOKUP_SEASON)).get(playerId)?.single;
  }, 30000);

  afterAll(async () => {
    await fixture?.cleanup();
    await sequelize?.close();
  });

  it("includes an update publication dated exactly on 7 May 00:00", async () => {
    expect(await singleFor(fixture.exact.id, fixture.systemA.id)).toBe(6);
  });

  it("uses only the given ranking system", async () => {
    expect(await singleFor(fixture.twoSystems.id, fixture.systemA.id)).toBe(8);
    expect(await singleFor(fixture.twoSystems.id, fixture.systemB.id)).toBe(3);
  });

  it("ignores weekly (non-update) publications", async () => {
    expect(await singleFor(fixture.weeklyOnly.id, fixture.systemA.id)).toBeUndefined();
  });

  it("returns no place when the player has none before the cutoff", async () => {
    expect(await singleFor(fixture.noPlace.id, fixture.systemA.id)).toBeUndefined();
  });
});
