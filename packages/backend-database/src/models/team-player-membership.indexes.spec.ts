import "reflect-metadata";
import { QueryTypes } from "sequelize";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from ".";

/**
 * A player is on a team's list once (BAD-497). The model builds the unique index that
 * database/migrations/20261223110100-team_player_unique.js adds, so sync() in tests matches.
 */
describe("TeamPlayerMembership unique (player, team)", () => {
  let sequelize: Sequelize;

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
  });

  afterAll(() => sequelize.close());

  it("builds a unique index on playerId, teamId and keeps the other indexes", async () => {
    const table = "public.TeamPlayerMemberships";
    const list = await sequelize.query<{ name: string; unique: number }>(
      `PRAGMA index_list("${table}")`,
      { type: QueryTypes.SELECT }
    );
    const byName = new Map(list.map((row) => [row.name, row.unique]));
    expect(byName.get("team_player_memberships_player_team_key")).toBe(1);
    expect(byName.get("player_team_index")).toBe(0);
    expect(byName.get("team_player_memberships_team_idx")).toBe(0);

    const columns = await sequelize.query<{ name: string; key: number }>(
      `PRAGMA index_xinfo("team_player_memberships_player_team_key")`,
      { type: QueryTypes.SELECT }
    );
    expect(columns.filter((c) => c.key === 1).map((c) => c.name)).toEqual(["playerId", "teamId"]);
  });
});
