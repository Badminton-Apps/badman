import "reflect-metadata";
import { alsoRunInTimezone } from "../../../../jest.also-run-in-timezone";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from "../models";
import { Player, RankingPlace, RankingSystem } from "../models";
import { savedLineUpOrderRankingDate } from "@badman/utils";
import { findLatestRankingPlaces } from "./latest-ranking-places";

/**
 * Runs the lookup on in-memory SQLite (the dialect of the unit specs that load
 * DatabaseModule); the BAD-409 integration specs cover Postgres.
 *
 * Places are stored at midnight UTC, like the ranking sync writes them. `single`
 * tells which row came back.
 */
describe("findLatestRankingPlaces", () => {
  let sequelize: Sequelize;
  let systemA: RankingSystem;
  let systemB: RankingSystem;
  let player: Player;
  let other: Player;
  let empty: Player;

  const place = (
    playerId: string,
    systemId: string,
    date: string,
    single: number,
    updatePossible = true
  ) =>
    RankingPlace.create(
      {
        playerId,
        systemId,
        rankingDate: new Date(date.includes("T") ? date : `${date}T00:00:00.000Z`),
        single,
        double: single,
        mix: single,
        updatePossible,
      },
      { hooks: false }
    );

  const singles = (map: Map<string, { single: number | null }>) =>
    Object.fromEntries([...map].map(([id, p]) => [id, p.single]));

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });

    [systemA, systemB] = await Promise.all(
      ["A", "B"].map((name) => RankingSystem.create({ name: `system ${name}` }, { hooks: false }))
    );
    [player, other, empty] = await Promise.all(
      ["player", "other", "empty"].map((firstName) =>
        Player.create({ firstName, lastName: "test", memberId: firstName }, { hooks: false })
      )
    );

    await place(player.id, systemA.id, "2026-05-04", 10);
    await place(player.id, systemA.id, "2026-05-25", 9, false);
    await place(player.id, systemA.id, "2026-06-01", 8);
    await place(player.id, systemA.id, "2026-06-08", 7, false);
    await place(player.id, systemA.id, "2026-06-10", 6);
    await place(player.id, systemA.id, "2026-06-11", 5);
    await place(player.id, systemB.id, "2026-06-09", 3);
    await place(other.id, systemA.id, "2026-06-02", 4);
  });

  afterAll(async () => {
    await sequelize?.close();
  });

  it("returns the newest place on or before the date, the date itself included", async () => {
    const result = await findLatestRankingPlaces({
      playerIds: [player.id],
      systemId: systemA.id,
      onOrBefore: "2026-06-10",
    });
    expect(singles(result)).toEqual({ [player.id]: 6 });
  });

  it("excludes the day after", async () => {
    const result = await findLatestRankingPlaces({
      playerIds: [player.id],
      systemId: systemA.id,
      onOrBefore: "2026-06-09",
    });
    expect(singles(result)).toEqual({ [player.id]: 7 });
  });

  it("filters on the ranking system", async () => {
    const result = await findLatestRankingPlaces({
      playerIds: [player.id],
      systemId: systemB.id,
      onOrBefore: "2026-06-10",
    });
    expect(singles(result)).toEqual({ [player.id]: 3 });
  });

  it("only takes update publications when asked", async () => {
    const result = await findLatestRankingPlaces({
      playerIds: [player.id],
      systemId: systemA.id,
      onOrBefore: "2026-06-09",
      updatePossibleOnly: true,
    });
    expect(singles(result)).toEqual({ [player.id]: 8 });
  });

  it("applies the lower bound of a window, both ends included", async () => {
    const may = await findLatestRankingPlaces({
      playerIds: [player.id, other.id],
      systemId: systemA.id,
      onOrAfter: "2026-05-01",
      onOrBefore: "2026-05-31",
      updatePossibleOnly: true,
    });
    expect(singles(may)).toEqual({ [player.id]: 10 });

    const firstWeekOfJune = await findLatestRankingPlaces({
      playerIds: [player.id, other.id],
      systemId: systemA.id,
      onOrAfter: "2026-06-02",
      onOrBefore: "2026-06-07",
    });
    expect(singles(firstWeekOfJune)).toEqual({ [other.id]: 4 });
  });

  it("matches a place stored at midnight Brussels of the same date", async () => {
    const brussels = await Player.create(
      { firstName: "brussels", lastName: "test", memberId: "brussels" },
      { hooks: false }
    );
    await place(brussels.id, systemA.id, "2026-06-09T22:00:00.000Z", 2);

    const onTheDay = await findLatestRankingPlaces({
      playerIds: [brussels.id],
      systemId: systemA.id,
      onOrAfter: "2026-06-10",
      onOrBefore: "2026-06-10",
    });
    expect(singles(onTheDay)).toEqual({ [brussels.id]: 2 });
  });

  it("returns several players in one call and leaves out players without a place", async () => {
    const result = await findLatestRankingPlaces({
      playerIds: [player.id, other.id, empty.id],
      systemId: systemA.id,
      onOrBefore: "2026-06-10",
    });
    expect(singles(result)).toEqual({ [player.id]: 6, [other.id]: 4 });
  });

  it("returns the row's fields as typed values", async () => {
    const result = await findLatestRankingPlaces({
      playerIds: [player.id],
      systemId: systemA.id,
      onOrBefore: "2026-06-10",
    });
    const latest = result.get(player.id);

    expect(latest).toEqual({
      id: expect.any(String),
      playerId: player.id,
      rankingDate: new Date("2026-06-10T00:00:00.000Z"),
      single: 6,
      double: 6,
      mix: 6,
      updatePossible: true,
    });
  });

  it("returns an empty map without a query for no players", async () => {
    const query = jest.spyOn(sequelize, "query");
    const result = await findLatestRankingPlaces({
      playerIds: [],
      systemId: systemA.id,
      onOrBefore: "2026-06-10",
    });

    expect(result.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
    query.mockRestore();
  });

  describe("line-up order examples (Badminton Vlaanderen, BAD-456)", () => {
    // Monday 7 December 2026 is an evaluation; a player rises through bonus points on the
    // weekly publication of Tuesday 8 December. A new ranking counts from its publication
    // day (C700 art. 713§5). Encounter times are 20:00 Brussels.
    let a: Player;
    let c: Player;
    const orderSingle = async (playerId: string, encounterStart: string) =>
      singles(
        await findLatestRankingPlaces({
          playerIds: [playerId],
          systemId: systemA.id,
          onOrBefore: savedLineUpOrderRankingDate(encounterStart, null),
        })
      )[playerId];

    beforeAll(async () => {
      [a, c] = await Promise.all(
        ["bv-a", "bv-c"].map((firstName) =>
          Player.create({ firstName, lastName: "test", memberId: firstName }, { hooks: false })
        )
      );
      await place(a.id, systemA.id, "2026-10-05", 6);
      await place(a.id, systemA.id, "2026-11-02", 5);
      await place(a.id, systemA.id, "2026-12-07", 4);
      await place(c.id, systemA.id, "2026-10-05", 6);
      await place(c.id, systemA.id, "2026-12-08", 5, false);
    });

    it("counts an evaluation for an encounter on the evening of that day", async () => {
      expect(await orderSingle(a.id, "2026-12-07T19:00:00.000Z")).toBe(4);
      expect(await orderSingle(a.id, "2026-12-05T19:00:00.000Z")).toBe(5);
    });

    it("counts a rise through bonus points from its weekly publication", async () => {
      expect(await orderSingle(c.id, "2026-12-12T19:00:00.000Z")).toBe(5);
      expect(await orderSingle(c.id, "2026-12-05T19:00:00.000Z")).toBe(6);
    });

    it("keeps the ranking of the playing date when the line-up is checked later", async () => {
      // Rose to 5 on 2 November: counts on 14 November, not on 31 October, and the later
      // rise to 4 does not count for 14 November.
      expect(await orderSingle(a.id, "2026-11-14T19:00:00.000Z")).toBe(5);
      expect(await orderSingle(a.id, "2026-10-31T19:00:00.000Z")).toBe(6);
    });

    it("keeps the original date's ranking for an encounter finished on a later date (C320 art. 72§3)", async () => {
      // Saved for 14 November, finished on 12 December, checked on 13 December.
      const date = savedLineUpOrderRankingDate(
        "2026-12-12T19:00:00.000Z",
        "2026-11-14",
        new Date("2026-12-13T10:00:00.000Z")
      );
      const result = await findLatestRankingPlaces({
        playerIds: [a.id],
        systemId: systemA.id,
        onOrBefore: date,
      });
      expect(singles(result)[a.id]).toBe(5);
    });
  });

  describe("on Postgres (BAD-414, S2 research C2)", () => {
    // Runs against the SQLite instance with the dialect reported as Postgres, so
    // only the SQL is checked here; the integration specs run it on Postgres.
    const postgresSql = async (options: Partial<Parameters<typeof findLatestRankingPlaces>[0]>) => {
      const dialect = jest.spyOn(sequelize, "getDialect").mockReturnValue("postgres");
      const query = jest.spyOn(sequelize, "query").mockResolvedValue([] as never);
      try {
        await findLatestRankingPlaces({
          playerIds: [player.id, other.id],
          systemId: systemA.id,
          onOrBefore: "2026-06-10",
          ...options,
        });
        const [sql, queryOptions] = query.mock.calls[0] as [string, { replacements: object }];
        return { sql: sql.replace(/\s+/g, " "), replacements: queryOptions.replacements };
      } finally {
        // The SQLite instance is shared with the other tests.
        dialect.mockRestore();
        query.mockRestore();
      }
    };

    it("takes one place per player from the index instead of reading every history", async () => {
      const { sql, replacements } = await postgresSql({});

      expect(sql).toContain("unnest(ARRAY[:playerIds]::uuid[])");
      expect(sql).toContain("CROSS JOIN LATERAL");
      expect(sql).toContain('"place"."playerId" = "player"."id"');
      expect(sql).toContain('ORDER BY "place"."rankingDate" DESC LIMIT 1');
      expect(sql).not.toContain("ROW_NUMBER");
      expect(replacements).toMatchObject({
        systemId: systemA.id,
        playerIds: [player.id, other.id],
      });
    });

    it("keeps the window and the update-publication filter inside the per-player lookup", async () => {
      const { sql } = await postgresSql({ onOrAfter: "2026-05-01", updatePossibleOnly: true });

      const lateral = sql.slice(sql.indexOf("CROSS JOIN LATERAL"));
      expect(lateral).toContain('"place"."systemId" = :systemId');
      expect(lateral).toContain('"place"."rankingDate" >= :start');
      expect(lateral).toContain('"place"."rankingDate" < :endExclusive');
      expect(lateral).toContain('"place"."updatePossible" = :updatePossible');
    });
  });
});

// The lookup compares instants, so it must not depend on the server timezone.
alsoRunInTimezone(__filename, "UTC");
