import "reflect-metadata";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from "..";
import { Player } from "../player.model";
import { RankingLastPlace } from "./ranking-last-place.model";
import { RankingPlace } from "./ranking-place.model";
import { RankingSystem } from "./ranking-system.model";

/**
 * The hook on RankingPlace that keeps RankingLastPlaces up to date when places
 * are created or destroyed (BAD-417, E1). Runs on in-memory SQLite.
 */
describe("RankingPlace last-place hook", () => {
  let sequelize: Sequelize;
  let system: RankingSystem;
  let otherSystem: RankingSystem;
  let lastPlaceQueries = 0;

  const date = (day: string) => new Date(`${day}T00:00:00.000Z`);

  const players = (count: number) =>
    Promise.all(
      Array.from({ length: count }, (_, i) =>
        Player.create(
          { firstName: `p${i}`, lastName: "test", memberId: `m${i}-${Math.random()}` },
          { hooks: false }
        )
      )
    );

  const lastPlace = (playerId: string, systemId = system.id) =>
    RankingLastPlace.findOne({ where: { playerId, systemId } });

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({
      dialect: "sqlite",
      storage: ":memory:",
      models,
      logging: (sql: string) => {
        if (sql.includes("RankingLastPlaces")) {
          lastPlaceQueries++;
        }
      },
    });
    await sequelize.sync({ force: true });
    [system, otherSystem] = await Promise.all(
      ["A", "B"].map((name) => RankingSystem.create({ name: `system ${name}` }, { hooks: false }))
    );
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(() => {
    lastPlaceQueries = 0;
  });

  it("creates the last place of a player who has none, with the place's values", async () => {
    const [player] = await players(1);

    await RankingPlace.bulkCreate([
      {
        playerId: player.id,
        systemId: system.id,
        rankingDate: date("2026-11-22"),
        single: 5,
        singlePoints: 120,
        singleRank: 40,
        double: 6,
        mix: 7,
        gender: "M",
      },
    ]);

    const last = await lastPlace(player.id);
    expect(last).toMatchObject({
      rankingDate: date("2026-11-22"),
      single: 5,
      singlePoints: 120,
      singleRank: 40,
      double: 6,
      mix: 7,
      gender: "M",
      singleInactive: false,
    });
  });

  it("moves the last place on to a newer place and keeps the values the place leaves empty", async () => {
    const [player] = await players(1);
    await RankingLastPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-15"),
      single: 8,
      singlePoints: 50,
      double: 8,
      mix: 8,
      gender: "M",
    });

    await RankingPlace.bulkCreate([
      { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 7 },
    ]);

    const last = await lastPlace(player.id);
    expect(last).toMatchObject({
      rankingDate: date("2026-11-22"),
      single: 7,
      singlePoints: 50,
      double: 8,
      gender: "M",
    });
    expect(await RankingLastPlace.count({ where: { playerId: player.id } })).toBe(1);
  });

  it("moves updatedAt on when the last place changes, and not when nothing changes", async () => {
    const [player] = await players(1);
    await RankingLastPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-15"),
      single: 8,
    });
    const before = (await lastPlace(player.id))?.updatedAt?.getTime();
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

    await tick();
    await RankingPlace.bulkCreate([
      { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-15"), single: 8 },
    ]);
    expect((await lastPlace(player.id))?.updatedAt?.getTime()).toBe(before);

    await tick();
    await RankingPlace.bulkCreate([
      { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 8 },
    ]);
    expect((await lastPlace(player.id))?.updatedAt?.getTime()).toBeGreaterThan(before ?? 0);
  });

  it("updates the last place for a place on the same date", async () => {
    const [player] = await players(1);
    await RankingLastPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-22"),
      single: 8,
    });

    await RankingPlace.bulkCreate([
      { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 6 },
    ]);

    expect((await lastPlace(player.id))?.single).toBe(6);
  });

  it("updates a last place that has no date", async () => {
    const [player] = await players(1);
    await RankingLastPlace.create({ playerId: player.id, systemId: system.id, single: 8 });

    await RankingPlace.bulkCreate([
      { playerId: player.id, systemId: system.id, rankingDate: date("2026-01-01"), single: 6 },
    ]);

    expect(await lastPlace(player.id)).toMatchObject({
      single: 6,
      rankingDate: date("2026-01-01"),
    });
  });

  it("leaves the last place alone for an older place", async () => {
    const [player] = await players(1);
    await RankingLastPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-22"),
      single: 8,
    });

    await RankingPlace.bulkCreate([
      { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-15"), single: 3 },
    ]);

    expect(await lastPlace(player.id)).toMatchObject({
      single: 8,
      rankingDate: date("2026-11-22"),
    });
  });

  it("only touches the last place of the place's own system", async () => {
    const [player] = await players(1);
    await RankingLastPlace.create({
      playerId: player.id,
      systemId: otherSystem.id,
      rankingDate: date("2026-11-15"),
      single: 9,
    });

    await RankingPlace.bulkCreate([
      { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 4 },
    ]);

    expect((await lastPlace(player.id, otherSystem.id))?.single).toBe(9);
    expect((await lastPlace(player.id))?.single).toBe(4);
  });

  it("writes inactive flags the place sets, also false", async () => {
    const [player] = await players(1);
    await RankingLastPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-15"),
      singleInactive: true,
    });

    await RankingPlace.bulkCreate([
      {
        playerId: player.id,
        systemId: system.id,
        rankingDate: date("2026-11-22"),
        single: 4,
        singleInactive: false,
      },
    ]);

    expect((await lastPlace(player.id))?.singleInactive).toBe(false);
  });

  it("handles a batch with new, newer and older places together", async () => {
    const [fresh, newer, older] = await players(3);
    for (const player of [newer, older]) {
      await RankingLastPlace.create({
        playerId: player.id,
        systemId: system.id,
        rankingDate: date("2026-11-15"),
        single: 8,
      });
    }

    await RankingPlace.bulkCreate([
      { playerId: fresh.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 1 },
      { playerId: newer.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 2 },
      { playerId: older.id, systemId: system.id, rankingDate: date("2026-11-08"), single: 3 },
    ]);

    expect((await lastPlace(fresh.id))?.single).toBe(1);
    expect((await lastPlace(newer.id))?.single).toBe(2);
    expect((await lastPlace(older.id))?.single).toBe(8);
  });

  it("applies two places of one player in one batch in order", async () => {
    const [newerFirst, olderFirst] = await players(2);

    await RankingPlace.bulkCreate([
      { playerId: newerFirst.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 2 },
      { playerId: newerFirst.id, systemId: system.id, rankingDate: date("2026-11-15"), single: 3 },
      { playerId: olderFirst.id, systemId: system.id, rankingDate: date("2026-11-15"), single: 3 },
      {
        playerId: olderFirst.id,
        systemId: system.id,
        rankingDate: date("2026-11-22"),
        double: 4,
      },
    ]);

    expect(await lastPlace(newerFirst.id)).toMatchObject({
      single: 2,
      rankingDate: date("2026-11-22"),
    });
    expect(await lastPlace(olderFirst.id)).toMatchObject({
      single: 3,
      double: 4,
      rankingDate: date("2026-11-22"),
    });
  });

  it("updates the last place when a place is updated", async () => {
    const [player] = await players(1);
    const place = await RankingPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-22"),
      single: 4,
    });

    await place.update({ single: 3 });

    expect((await lastPlace(player.id))?.single).toBe(3);
  });

  it("does not start a last place when a place of a player without one is updated or destroyed", async () => {
    const [updated, destroyed] = await players(2);
    // Stored without hooks, so neither player has a last place yet.
    const [place, other] = await Promise.all(
      [updated, destroyed].map((player) =>
        RankingPlace.create(
          { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 4 },
          { hooks: false }
        )
      )
    );

    await place.update({ single: 3 });
    await other.destroy();

    expect(await lastPlace(updated.id)).toBeNull();
    expect(await lastPlace(destroyed.id)).toBeNull();
  });

  describe("a last place another writer added or changed after it was read", () => {
    // Simulate the race: the hook reads no last place, but one exists.
    const hideStored = () => jest.spyOn(RankingLastPlace, "findAll").mockResolvedValueOnce([]);
    afterEach(() => jest.restoreAllMocks());

    it("keeps a newer stored last place", async () => {
      const [player] = await players(1);
      await RankingLastPlace.create({
        playerId: player.id,
        systemId: system.id,
        rankingDate: date("2026-11-22"),
        single: 8,
      });
      hideStored();

      await RankingPlace.bulkCreate([
        { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-15"), single: 3 },
      ]);

      expect(await lastPlace(player.id)).toMatchObject({
        single: 8,
        rankingDate: date("2026-11-22"),
      });
    });

    it("keeps the stored values the place leaves empty", async () => {
      const [player] = await players(1);
      await RankingLastPlace.create({
        playerId: player.id,
        systemId: system.id,
        rankingDate: date("2026-11-15"),
        single: 12,
        double: 12,
        mix: 12,
      });
      hideStored();

      await RankingPlace.bulkCreate([
        { playerId: player.id, systemId: system.id, rankingDate: date("2026-11-22"), single: 5 },
      ]);

      expect(await lastPlace(player.id)).toMatchObject({
        single: 5,
        double: 12,
        mix: 12,
        rankingDate: date("2026-11-22"),
      });
    });
  });

  it("updates the last place when a single place is created", async () => {
    const [player] = await players(1);

    await RankingPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-22"),
      single: 4,
    });

    expect((await lastPlace(player.id))?.single).toBe(4);
  });

  it("uses the same number of last-place queries for 3 players as for 30 (BAD-417, E1)", async () => {
    const run = async (count: number) => {
      const batch = await players(count);
      // A third of them already have an older last place.
      for (const player of batch.slice(0, count / 3)) {
        await RankingLastPlace.create({
          playerId: player.id,
          systemId: system.id,
          rankingDate: date("2026-11-15"),
          single: 8,
        });
      }
      lastPlaceQueries = 0;
      await RankingPlace.bulkCreate(
        batch.map((player) => ({
          playerId: player.id,
          systemId: system.id,
          rankingDate: date("2026-11-22"),
          single: 5,
        }))
      );
      return lastPlaceQueries;
    };

    expect(await run(30)).toBe(await run(3));
  });

  it("current behaviour, fixed in BAD-429: destroying the newest place leaves the last place on it", async () => {
    // The destroy hook offers the previous place, but the date check only
    // accepts places on or after the last place's date, so nothing changes.
    const [player] = await players(1);
    await RankingPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-15"),
      single: 8,
    });
    const newest = await RankingPlace.create({
      playerId: player.id,
      systemId: system.id,
      rankingDate: date("2026-11-22"),
      single: 4,
    });

    await newest.destroy();

    expect(await lastPlace(player.id)).toMatchObject({
      single: 4,
      rankingDate: date("2026-11-22"),
    });
  });
});
