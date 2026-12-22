import "reflect-metadata";
import { QueryTypes } from "sequelize";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from ".";

/**
 * The model declarations must build the same delete actions that the migration
 * `20261222100000-safe_delete_foreign_keys` sets in production (BAD-472,
 * specs/041-s4-authorization-hygiene data-model "Foreign key actions"), so
 * `sync()` in tests matches production: deleting a player, location or court
 * keeps the history that only refers to it, and a club or team with history
 * cannot be deleted.
 */
type Expected = { table: string; column: string; references: string; onDelete: string };

const EXPECTED: Expected[] = [
  {
    table: "EncounterCompetitions",
    column: "enteredById",
    references: "Players",
    onDelete: "SET NULL",
  },
  {
    table: "EncounterCompetitions",
    column: "acceptedById",
    references: "Players",
    onDelete: "SET NULL",
  },
  {
    table: "EncounterCompetitions",
    column: "gameLeaderId",
    references: "Players",
    onDelete: "SET NULL",
  },
  { table: "Teams", column: "captainId", references: "Players", onDelete: "SET NULL" },
  { table: "Logs", column: "playerId", references: "Players", onDelete: "SET NULL" },
  { table: "Teams", column: "prefferedLocationId", references: "Locations", onDelete: "SET NULL" },
  { table: "Teams", column: "prefferedLocation2Id", references: "Locations", onDelete: "SET NULL" },
  {
    table: "EncounterCompetitions",
    column: "locationId",
    references: "Locations",
    onDelete: "SET NULL",
  },
  {
    table: "EncounterCompetitions",
    column: "originalLocationId",
    references: "Locations",
    onDelete: "SET NULL",
  },
  {
    table: "EncounterChangeDates",
    column: "locationId",
    references: "Locations",
    onDelete: "SET NULL",
  },
  { table: "Games", column: "courtId", references: "Courts", onDelete: "SET NULL" },
  { table: "Teams", column: "clubId", references: "Clubs", onDelete: "RESTRICT" },
  {
    table: "EncounterCompetitions",
    column: "homeTeamId",
    references: "Teams",
    onDelete: "RESTRICT",
  },
  {
    table: "EncounterCompetitions",
    column: "awayTeamId",
    references: "Teams",
    onDelete: "RESTRICT",
  },
];

describe("delete actions of history foreign keys in the model declarations (BAD-472)", () => {
  let sequelize: Sequelize;
  let tables: string[];

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });

    const rows = await sequelize.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
      { type: QueryTypes.SELECT }
    );
    tables = rows.map((r) => r.name);
  });

  afterAll(() => sequelize.close());

  // SQLite has no schemas; Sequelize stores the table as "<schema>.<table>".
  const fullName = (table: string) => {
    const name = tables.find((t) => t.split(".").pop() === table);
    if (!name) throw new Error(`table ${table} not built`);
    return name;
  };

  it.each(EXPECTED)(
    "$table $column → $references is ON DELETE $onDelete",
    async ({ table, column, references, onDelete }) => {
      const keys = await sequelize.query<{ from: string; table: string; on_delete: string }>(
        `PRAGMA foreign_key_list("${fullName(table)}")`,
        { type: QueryTypes.SELECT }
      );
      const key = keys.find((k) => k.from === column);
      expect(key).toBeDefined();
      expect(key?.table.split(".").pop()).toBe(references);
      expect(key?.on_delete).toBe(onDelete);
    }
  );
});
