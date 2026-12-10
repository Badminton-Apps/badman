import "reflect-metadata";
import { QueryTypes } from "sequelize";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from ".";

/**
 * The model declarations must build the indexes that the S2 migrations add and
 * leave out the ones they drop (BAD-412, specs/040-s2-slow-queries research
 * A1–A10), so `sync()` in tests matches production for those indexes.
 */
type Expected = {
  name: string;
  table: string;
  columns: string[];
  /** The partial index condition as SQLite stores it. */
  where?: string;
};

const ADDED: Expected[] = [
  {
    name: "notifications_unread_send_to_idx",
    table: "Notifications",
    columns: ["sendToId"],
    where: "`read` = 0",
  },
  { name: "entries_team_idx", table: "Entries", columns: ["teamId"] },
  { name: "entries_draw_idx", table: "Entries", columns: ["drawId"] },
  { name: "entries_sub_event_idx", table: "Entries", columns: ["subEventId"] },
  { name: "standings_entry_idx", table: "Standings", columns: ["entryId"] },
  { name: "encounter_competitions_draw_idx", table: "EncounterCompetitions", columns: ["drawId"] },
  {
    name: "encounter_competitions_home_team_date_idx",
    table: "EncounterCompetitions",
    columns: ["homeTeamId", "date"],
  },
  {
    name: "encounter_competitions_away_team_date_idx",
    table: "EncounterCompetitions",
    columns: ["awayTeamId", "date"],
  },
  { name: "assemblies_encounter_idx", table: "Assemblies", columns: ["encounterId"] },
  {
    name: "encounter_changes_encounter_created_idx",
    table: "EncounterChanges",
    columns: ["encounterId", "createdAt DESC"],
  },
  {
    name: "encounter_change_dates_change_idx",
    table: "EncounterChangeDates",
    columns: ["encounterChangeId"],
  },
  {
    name: "team_player_memberships_team_idx",
    table: "TeamPlayerMemberships",
    columns: ["teamId"],
  },
  {
    name: "club_player_memberships_club_idx",
    table: "ClubPlayerMemberships",
    columns: ["clubId"],
  },
  { name: "games_played_at_idx", table: "Games", columns: ["playedAt"] },
  {
    name: "ranking_points_system_date_idx",
    table: "RankingPoints",
    columns: ["systemId", "rankingDate"],
  },
];

// players_sub_idx was added in S2 and replaced by players_sub_unique_idx (BAD-468).
const DROPPED = ["lastPlaces_ranking_index", "ranking_index", "players_sub_idx"];

/**
 * Indexes the same tables already had through `@Index` decorators. `@Table({
 * indexes })` replaces a model's decorator indexes instead of adding to them, so
 * these guard against losing one when an index is declared there.
 */
const KEPT = [
  "players_first_name",
  "players_last_name",
  "players_member_id",
  "game_parent_index",
  "player_team_index",
  "player_club_index",
  "point_system_index",
];

describe("S2 indexes in the model declarations", () => {
  let sequelize: Sequelize;
  let indexes: Map<string, { table: string; sql: string | null }>;

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });

    const rows = await sequelize.query<{ name: string; tbl_name: string; sql: string | null }>(
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index'",
      { type: QueryTypes.SELECT }
    );
    indexes = new Map(rows.map((r) => [r.name, { table: r.tbl_name, sql: r.sql }]));
  });

  afterAll(() => sequelize.close());

  const columnsOf = async (name: string) => {
    const rows = await sequelize.query<{ name: string; desc: number; key: number }>(
      `PRAGMA index_xinfo("${name}")`,
      { type: QueryTypes.SELECT }
    );
    return rows.filter((r) => r.key === 1).map((r) => (r.desc ? `${r.name} DESC` : r.name));
  };

  /** 0 or 1; undefined when SQLite does not list the index for the table. */
  const uniqueFlag = async (name: string, table: string) => {
    const rows = await sequelize.query<{ name: string; unique: number }>(
      `PRAGMA index_list("${table}")`,
      { type: QueryTypes.SELECT }
    );
    return rows.find((r) => r.name === name)?.unique;
  };

  it.each(ADDED)("builds $name on $table", async ({ name, table, columns, where }) => {
    const index = indexes.get(name);
    expect(index).toBeDefined();
    // SQLite has no schemas; Sequelize stores the table as "<schema>.<table>".
    expect(index?.table.split(".").pop()).toBe(table);
    expect(await columnsOf(name)).toEqual(columns);
    expect(index?.sql?.split(/\bWHERE\b/)[1]?.trim()).toBe(where);
    expect(await uniqueFlag(name, index?.table ?? "")).toBe(0);
  });

  it.each(DROPPED)("does not build %s", (name) => {
    expect(indexes.has(name)).toBe(false);
  });

  it.each(KEPT)("still builds %s", (name) => {
    expect(indexes.has(name)).toBe(true);
  });

  it("builds players_sub_unique_idx: one login links one profile (BAD-468)", async () => {
    const index = indexes.get("players_sub_unique_idx");
    expect(index?.table.split(".").pop()).toBe("Players");
    expect(await columnsOf("players_sub_unique_idx")).toEqual(["sub"]);
    expect(index?.sql?.split(/\bWHERE\b/)[1]?.trim()).toBe("`sub` IS NOT NULL");
    expect(await uniqueFlag("players_sub_unique_idx", index?.table ?? "")).toBe(1);
  });
});
