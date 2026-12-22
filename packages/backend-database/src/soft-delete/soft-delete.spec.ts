import "reflect-metadata";
import { LoggingAction, SubEventTypeEnum } from "@badman/utils";
import { QueryTypes } from "sequelize";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { slugifyModels } from "../database.module";
import * as sequelizeModels from "../models";
import {
  Club,
  EventCompetition,
  EventTournament,
  Location,
  Logging,
  Player,
  Team,
} from "../models";
import {
  activeFirst,
  logStillDeleted,
  RestoreConflictError,
  restoreDeleted,
  restoreForSync,
  softDelete,
} from "./soft-delete";

describe("soft delete (BAD-475)", () => {
  let sequelize: Sequelize;

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
    slugifyModels();
  });

  afterAll(() => sequelize.close());

  beforeEach(async () => {
    await Logging.destroy({ where: {}, truncate: true });
    for (const model of [Team, Location, Club, Player, EventCompetition, EventTournament]) {
      await (model as unknown as typeof Club).destroy({ where: {}, force: true });
    }
  });

  it.each([Club, Player, Team, Location, EventCompetition, EventTournament])(
    "%p is paranoid",
    (model) => {
      expect(model.options.paranoid).toBe(true);
    }
  );

  describe("softDelete", () => {
    it("hides the record from normal queries and keeps it, with who deleted it", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });

      await sequelize.transaction((t) => softDelete("Club", [club.id], "admin-1", t));

      expect(await Club.findByPk(club.id)).toBeNull();
      const kept = await Club.findByPk(club.id, { paranoid: false });
      expect(kept?.deletedAt).toBeInstanceOf(Date);
      expect(kept?.deletedById).toBe("admin-1");
    });

    it("keeps what refers to the record: a deleted club's teams stay", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });
      const team = await Team.create({
        clubId: club.id,
        season: 2026,
        teamNumber: 1,
        type: SubEventTypeEnum.MX,
      });

      await sequelize.transaction((t) => softDelete("Club", [club.id], "admin-1", t));

      const kept = await Team.findByPk(team.id);
      expect(kept?.clubId).toBe(club.id);
    });

    it("leaves records that are already deleted alone", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });
      await sequelize.transaction((t) => softDelete("Club", [club.id], "admin-1", t));

      const count = await sequelize.transaction((t) => softDelete("Club", [club.id], "admin-2", t));

      expect(count).toBe(0);
      expect((await Club.findByPk(club.id, { paranoid: false }))?.deletedById).toBe("admin-1");
    });
  });

  describe("partial unique indexes", () => {
    it("lets an active club take the number of a deleted one, but not of an active one", async () => {
      const old = await Club.create({ name: "Smash", clubId: 30001 });
      await sequelize.transaction((t) => softDelete("Club", [old.id], undefined, t));

      await expect(Club.create({ name: "Smash", clubId: 30001 })).resolves.toBeDefined();
      await expect(Club.create({ name: "Smash", clubId: 30001 })).rejects.toThrow();
    });

    it("lets a profile link a login that a deleted profile had", async () => {
      const old = await Player.create({ firstName: "A", lastName: "B", memberId: "1", sub: "x" });
      await sequelize.transaction((t) => softDelete("Player", [old.id], undefined, t));

      await expect(
        Player.create({ firstName: "C", lastName: "D", memberId: "2", sub: "x" })
      ).resolves.toBeDefined();
    });

    it("gives a new record a slug that no deleted record has", async () => {
      const old = await Club.create({ name: "Smash", clubId: 30001 });
      await sequelize.transaction((t) => softDelete("Club", [old.id], undefined, t));

      const fresh = await Club.create({ name: "Smash", clubId: 30002 });

      expect(fresh.slug).not.toBe(old.slug);
    });
  });

  describe("restoreDeleted", () => {
    it("makes the record active again", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });
      await sequelize.transaction((t) => softDelete("Club", [club.id], "admin-1", t));

      const restored = await sequelize.transaction((t) => restoreDeleted("Club", club.id, t));

      expect(restored).toBe(true);
      const back = await Club.findByPk(club.id);
      expect(back?.deletedAt).toBeNull();
      expect(back?.deletedById).toBeNull();
    });

    it("returns false for an active or unknown record", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });

      expect(await sequelize.transaction((t) => restoreDeleted("Club", club.id, t))).toBe(false);
    });

    it("refuses when an active record took its key", async () => {
      const old = await Club.create({ name: "Smash", clubId: 30001 });
      await sequelize.transaction((t) => softDelete("Club", [old.id], undefined, t));
      await Club.create({ name: "Smash", clubId: 30001 });

      await expect(
        sequelize.transaction((t) => restoreDeleted("Club", old.id, t))
      ).rejects.toBeInstanceOf(RestoreConflictError);
    });
  });

  describe("restoreForSync", () => {
    it("restores deleted records with an audit entry without actor and skips active ones", async () => {
      const deleted = await Player.create({ firstName: "A", lastName: "B", memberId: "1" });
      const active = await Player.create({ firstName: "C", lastName: "D", memberId: "2" });
      await sequelize.transaction((t) => softDelete("Player", [deleted.id], "admin-1", t));
      const found = await Player.findAll({ paranoid: false });

      await sequelize.transaction((t) => restoreForSync("Player", found, t));

      expect(await Player.findByPk(deleted.id)).not.toBeNull();
      expect(found.every((p) => p.deletedAt === null)).toBe(true);
      const entries = await Logging.findAll();
      expect(entries).toHaveLength(1);
      expect(entries[0].action).toBe(LoggingAction.RecordRestored);
      expect(entries[0].playerId).toBeNull();
      expect(entries[0].meta).toMatchObject({
        entity: "Player",
        id: deleted.id,
        actorId: null,
        before: { deletedById: "admin-1" },
        after: { restoredBy: "sync" },
      });
      // The active player is left alone: still active, and no audit entry names it.
      expect((await Player.findByPk(active.id, { paranoid: false }))?.deletedAt ?? null).toBeNull();
      expect(entries.some((e) => (e.meta as { id?: string })?.id === active.id)).toBe(false);
    });

    it("opens a transaction when the sync has none", async () => {
      const deleted = await Club.create({ name: "Smash", clubId: 30001 });
      await sequelize.transaction((t) => softDelete("Club", [deleted.id], undefined, t));

      await restoreForSync("Club", [await Club.findByPk(deleted.id, { paranoid: false })]);

      expect(await Club.findByPk(deleted.id)).not.toBeNull();
    });

    it("leaves a record deleted when an active one took its key, and carries on", async () => {
      const taken = await Club.create({ name: "Smash", clubId: 30001 });
      const free = await Club.create({ name: "Drive", clubId: 30002 });
      await sequelize.transaction((t) => softDelete("Club", [taken.id, free.id], undefined, t));
      await Club.create({ name: "Smash", clubId: 30001 });
      const found = await Club.findAll({ where: { id: [taken.id, free.id] }, paranoid: false });

      const stillDeleted = await sequelize.transaction((t) => restoreForSync("Club", found, t));

      expect(stillDeleted).toEqual([taken.id]);
      expect(await Club.findByPk(taken.id)).toBeNull();
      expect(await Club.findByPk(free.id)).not.toBeNull();
    });

    it("returns no ids when everything was restored", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });
      await sequelize.transaction((t) => softDelete("Club", [club.id], undefined, t));
      const found = await Club.findAll({ paranoid: false });

      expect(await sequelize.transaction((t) => restoreForSync("Club", found, t))).toEqual([]);
    });
  });

  describe("logStillDeleted", () => {
    it("logs the ids that stay deleted at error level, and nothing when there are none", () => {
      const log = { error: jest.fn() };

      logStillDeleted(log, "Player", []);
      expect(log.error).not.toHaveBeenCalled();

      logStillDeleted(log, "Player", ["p1", "p2"]);
      expect(log.error).toHaveBeenCalledWith(expect.stringContaining("Player p1, p2 stay deleted"));
    });
  });

  it("activeFirst puts active records before deleted ones", () => {
    const sorted = activeFirst([
      { id: "a", deletedAt: new Date() },
      { id: "b", deletedAt: null },
    ]);
    expect(sorted.map((r) => r.id)).toEqual(["b", "a"]);
  });

  describe("index declarations match the migration", () => {
    const EXPECTED = [
      ["clubs_slug_active_key", "Clubs", ["slug"]],
      ["clubs_name_club_id_active_key", "Clubs", ["name", "clubId"]],
      ["players_slug_active_key", "Players", ["slug"]],
      ["players_name_member_id_active_key", "Players", ["firstName", "lastName", "memberId"]],
      ["teams_slug_active_key", "Teams", ["slug"]],
      ["event_competitions_slug_active_key", "EventCompetitions", ["slug"]],
      [
        "event_competitions_natural_active_key",
        "EventCompetitions",
        ["name", "season", "type", "visualCode"],
      ],
      ["event_tournaments_slug_active_key", "EventTournaments", ["slug"]],
      [
        "event_tournaments_natural_active_key",
        "EventTournaments",
        ["name", "firstDay", "visualCode"],
      ],
    ] as const;

    const indexSql = async (name: string) => {
      const rows = await sequelize.query<{ tbl_name: string; sql: string }>(
        "SELECT tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name = :name",
        { type: QueryTypes.SELECT, replacements: { name } }
      );
      return rows[0];
    };

    const columnsOf = async (name: string) => {
      const rows = await sequelize.query<{ name: string; key: number }>(
        `PRAGMA index_xinfo("${name}")`,
        { type: QueryTypes.SELECT }
      );
      return rows.filter((r) => r.key === 1).map((r) => r.name);
    };

    it.each(EXPECTED)("builds %s on %s", async (name, table, columns) => {
      const index = await indexSql(name);
      expect(index?.tbl_name.split(".").pop()).toBe(table);
      expect(await columnsOf(name)).toEqual(columns);
      expect(index?.sql).toMatch(/^CREATE UNIQUE INDEX/);
      expect(index?.sql.split(/\bWHERE\b/)[1]?.trim()).toBe("`deletedAt` IS NULL");
    });

    it("builds players_sub_active_key: one login links one profile that is not deleted", async () => {
      const index = await indexSql("players_sub_active_key");
      expect(await columnsOf("players_sub_active_key")).toEqual(["sub"]);
      expect(index?.sql.split(/\bWHERE\b/)[1]?.trim()).toBe(
        "`sub` IS NOT NULL AND `deletedAt` IS NULL"
      );
    });

    it.each(["Clubs", "Players", "Teams", "Locations", "EventCompetitions", "EventTournaments"])(
      "has no unique constraint left on %s that would count deleted records",
      async (table) => {
        const [schemaTable] = await sequelize.query<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE :table",
          { type: QueryTypes.SELECT, replacements: { table: `%.${table}` } }
        );
        const indexes = await sequelize.query<{ name: string; unique: number; origin: string }>(
          `PRAGMA index_list("${schemaTable.name}")`,
          { type: QueryTypes.SELECT }
        );
        expect(indexes.filter((i) => i.unique && i.origin === "u")).toEqual([]);
      }
    );
  });
});
