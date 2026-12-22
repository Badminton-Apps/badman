import "reflect-metadata";
import { randomUUID } from "crypto";
import { LoggingAction } from "@badman/utils";
import { Op, UniqueConstraintError } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { slugifyModels } from "../database.module";
import { connectIntegrationDb } from "../_testing/integration-db";
import { Club, Logging, Player } from "../models";
import { restoreDeleted, RestoreConflictError, restoreForSync, softDelete } from "./soft-delete";

/**
 * BAD-475 against a real Postgres: the partial unique indexes of the migration
 * `20261223100100-soft_delete_unique_indexes`, and restoring records for a sync, where a
 * conflicting restore must not abort the sync's transaction. Run the migrations on the dev
 * database first. Opt-in (RUN_INTEGRATION_TESTS=1) and local only. Every row is tagged
 * `bad475-`; leftovers of a crashed run are removed at the start.
 */
const TAG = "bad475-";
const CLUB_NUMBER = 947_501;

const sequelize: Sequelize | null = connectIntegrationDb("Soft delete integration tests");
const describeOrSkip = sequelize ? describe : describe.skip;

async function removeTagged() {
  const clubs = await Club.findAll({
    where: { name: { [Op.like]: `${TAG}%` } },
    paranoid: false,
  });
  const players = await Player.findAll({
    where: { firstName: { [Op.like]: `${TAG}%` } },
    paranoid: false,
  });
  const ids = [...clubs, ...players].map((r) => r.id);
  if (ids.length > 0) {
    await sequelize?.query(`DELETE FROM system."Logs" WHERE "meta"->>'id' IN (:ids)`, {
      replacements: { ids },
    });
  }
  await Club.destroy({ where: { id: clubs.map((c) => c.id) }, force: true, hooks: false });
  await Player.destroy({ where: { id: players.map((p) => p.id) }, force: true, hooks: false });
}

describeOrSkip("soft delete on Postgres (BAD-475)", () => {
  beforeAll(async () => {
    await sequelize?.authenticate();
    slugifyModels();
    await removeTagged();
  });

  afterEach(() => removeTagged());

  afterAll(async () => {
    await removeTagged();
    await sequelize?.close();
  });

  const club = (name: string, clubId = CLUB_NUMBER) =>
    Club.create({ name: `${TAG}${name}`, clubId });

  it("lets an active club take the name and number of a deleted one, not of an active one", async () => {
    const old = await club("Smash");
    await sequelize?.transaction((t) => softDelete("Club", [old.id], undefined, t));

    await expect(club("Smash")).resolves.toBeDefined();
    await expect(club("Smash")).rejects.toBeInstanceOf(UniqueConstraintError);
  });

  it("lets a profile link the login of a deleted profile, but not of an active one", async () => {
    const sub = `${TAG}auth0|1`;
    const old = await Player.create({ firstName: `${TAG}A`, lastName: "B", memberId: "x1", sub });
    await sequelize?.transaction((t) => softDelete("Player", [old.id], undefined, t));

    await expect(
      Player.create({ firstName: `${TAG}C`, lastName: "D", memberId: "x2", sub })
    ).resolves.toBeDefined();
    await expect(
      Player.create({ firstName: `${TAG}E`, lastName: "F", memberId: "x3", sub })
    ).rejects.toBeInstanceOf(UniqueConstraintError);
  });

  it("gives a new club a slug that no deleted club has", async () => {
    const old = await club("Slug");
    await sequelize?.transaction((t) => softDelete("Club", [old.id], undefined, t));

    const fresh = await club("Slug", CLUB_NUMBER + 1);

    expect(fresh.slug).not.toBe(old.slug);
  });

  it("refuses a restore when an active record took the key", async () => {
    const old = await club("Taken");
    await sequelize?.transaction((t) => softDelete("Club", [old.id], undefined, t));
    await club("Taken");

    await expect(
      sequelize?.transaction((t) => restoreDeleted("Club", old.id, t))
    ).rejects.toBeInstanceOf(RestoreConflictError);
  });

  it("restores for a sync, skips a conflicting record and keeps the transaction usable", async () => {
    const taken = await club("Taken");
    const free = await club("Free", CLUB_NUMBER + 1);
    await sequelize?.transaction((t) => softDelete("Club", [taken.id, free.id], randomUUID(), t));
    await club("Taken");
    const found = await Club.findAll({ where: { id: [taken.id, free.id] }, paranoid: false });

    await sequelize?.transaction(async (t) => {
      await restoreForSync("Club", found, t);
      // The sync goes on in the same transaction after the refused restore.
      await Club.update({ abbreviation: "OK" }, { where: { id: free.id }, transaction: t });
    });

    expect(await Club.findByPk(taken.id)).toBeNull();
    expect((await Club.findByPk(free.id))?.abbreviation).toBe("OK");
    const entries = await Logging.findAll({
      where: {
        action: LoggingAction.RecordRestored,
        [Op.and]: [Sequelize.literal(`"meta"->>'id' = :id`)],
      },
      replacements: { id: free.id },
    } as never);
    expect(entries).toHaveLength(1);
    expect(entries[0].playerId).toBeNull();
  });
});
