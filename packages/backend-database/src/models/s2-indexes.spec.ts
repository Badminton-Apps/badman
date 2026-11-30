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
  partial?: boolean;
};

const ADDED: Expected[] = [
  { name: "players_sub_idx", table: "Players", columns: ["sub"], partial: true },
  {
    name: "notifications_unread_send_to_idx",
    table: "Notifications",
    columns: ["sendToId"],
    partial: true,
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

const DROPPED = ["players_id", "players_slug", "lastPlaces_ranking_index", "ranking_index"];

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

  it.each(ADDED)("builds $name on $table", async ({ name, table, columns, partial }) => {
    const index = indexes.get(name);
    expect(index).toBeDefined();
    // SQLite has no schemas; Sequelize stores the table as "<schema>.<table>".
    expect(index?.table.split(".").pop()).toBe(table);
    expect(await columnsOf(name)).toEqual(columns);
    expect(/\bWHERE\b/i.test(index?.sql ?? "")).toBe(partial ?? false);
  });

  it.each(DROPPED)("does not build %s", (name) => {
    expect(indexes.has(name)).toBe(false);
  });
});
