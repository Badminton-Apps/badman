import "reflect-metadata";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { alsoRunInTimezone } from "../../../../jest.also-run-in-timezone";
import * as sequelizeModels from "../models";
import { Player, RankingPlace, RankingSystem } from "../models";
import { findEnrollmentLevels } from "./enrollment-levels";

/**
 * The enrollment ranking of a season (BAD-401): the newest update publication
 * up to and including 7 May, with the C700 fallback for missing levels. Runs on
 * in-memory SQLite; places are stored at midnight UTC like the ranking sync
 * writes them.
 */
describe("findEnrollmentLevels", () => {
  let sequelize: Sequelize;
  let system: RankingSystem;
  let ranked: Player;
  let partly: Player;
  let unranked: Player;
  let boundary: Player;

  const place = (
    playerId: string,
    date: string,
    levels: { single: number | null; double: number | null; mix: number | null },
    updatePossible = true
  ) =>
    RankingPlace.create(
      {
        playerId,
        systemId: system.id,
        rankingDate: new Date(`${date}T00:00:00.000Z`),
        ...levels,
        updatePossible,
      },
      { hooks: false }
    );

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });

    system = await RankingSystem.create({ name: "primary", amountOfLevels: 12 }, { hooks: false });
    [ranked, partly, unranked, boundary] = await Promise.all(
      ["ranked", "partly", "unranked", "boundary"].map((firstName) =>
        Player.create({ firstName, lastName: "test", memberId: firstName }, { hooks: false })
      )
    );

    // The example of S2-V1: enkel 6 at the May evaluation, enkel 5 from 1 June.
    await place(ranked.id, "2026-04-06", { single: 7, double: 7, mix: 7 });
    await place(ranked.id, "2026-05-04", { single: 6, double: 6, mix: 6 });
    await place(ranked.id, "2026-05-07", { single: 4, double: 4, mix: 4 }, false);
    await place(ranked.id, "2026-06-01", { single: 5, double: 5, mix: 5 });
    await place(partly.id, "2026-05-04", { single: 9, double: null, mix: 11 });
    await place(boundary.id, "2026-05-07", { single: 3, double: 3, mix: 3 });
    await place(boundary.id, "2026-05-08", { single: 2, double: 2, mix: 2 });
  });

  afterAll(async () => {
    await sequelize?.close();
  });

  it("takes the May evaluation, not the June one or a weekly publication", async () => {
    const levels = await findEnrollmentLevels({
      playerIds: [ranked.id],
      systemId: system.id,
      season: 2026,
    });
    expect(levels.get(ranked.id)).toEqual({ single: 6, double: 6, mix: 6 });
  });

  it("includes an update publication on 7 May and not one on 8 May", async () => {
    const levels = await findEnrollmentLevels({
      playerIds: [boundary.id],
      systemId: system.id,
      season: 2026,
    });
    expect(levels.get(boundary.id)).toEqual({ single: 3, double: 3, mix: 3 });
  });

  it("fills a missing discipline and a player without a ranking (C700)", async () => {
    const levels = await findEnrollmentLevels({
      playerIds: [partly.id, unranked.id],
      systemId: system.id,
      season: 2026,
    });
    expect(levels.get(partly.id)).toEqual({ single: 9, double: 11, mix: 11 });
    expect(levels.get(unranked.id)).toEqual({ single: 12, double: 12, mix: 12 });
  });

  it("returns an empty map without players", async () => {
    const levels = await findEnrollmentLevels({ playerIds: [], systemId: system.id, season: 2026 });
    expect(levels.size).toBe(0);
  });
});

alsoRunInTimezone(__filename, "UTC");
