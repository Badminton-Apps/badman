import { Op } from "sequelize";
import { gamePlayerFilterAsSubquery, referencesGames } from "./encounter-filters";

/**
 * The player calendar filters encounters on "$games.players.id$", which needs a
 * join with games and players (BAD-414, S2 research C3, second part). These
 * helpers turn that filter into "id IN (subquery)" so the join can go.
 */
describe("encounter filters", () => {
  const subquery = (ids: string[]) => `subquery(${ids.join(",")})`;

  describe("gamePlayerFilterAsSubquery", () => {
    it("replaces the game player filter inside Op.or with an id subquery", () => {
      const date = { [Op.gte]: new Date("2026-10-01") };
      const where = {
        date,
        [Op.or]: [
          { homeTeamId: ["team-1"] },
          { gameLeaderId: "player-1" },
          { "$games.players.id$": "player-1" },
        ],
      };

      const result = gamePlayerFilterAsSubquery(where, subquery);

      expect(result).toEqual({
        date,
        [Op.or]: [
          { homeTeamId: ["team-1"] },
          { gameLeaderId: "player-1" },
          { id: { [Op.in]: "subquery(player-1)" } },
        ],
      });
      // The input is left as it was.
      expect(where[Op.or][2]).toEqual({ "$games.players.id$": "player-1" });
    });

    it("takes a list of players", () => {
      expect(gamePlayerFilterAsSubquery({ "$games.players.id$": ["a", "b"] }, subquery)).toEqual({
        id: { [Op.in]: "subquery(a,b)" },
      });
    });

    it("keeps forms it does not understand, so the caller still joins", () => {
      const operator = { "$games.players.id$": { [Op.ne]: "a" } };
      const withId = { id: "encounter-1", "$games.players.id$": "a" };

      expect(gamePlayerFilterAsSubquery(operator, subquery)).toEqual(operator);
      expect(gamePlayerFilterAsSubquery(withId, subquery)).toEqual(withId);
    });

    it("leaves dates and other values alone", () => {
      const at = new Date("2026-10-01");
      const result = gamePlayerFilterAsSubquery({ date: at }, subquery) as { date: Date };

      expect(result.date).toBe(at);
    });

    it("passes undefined through", () => {
      expect(gamePlayerFilterAsSubquery(undefined, subquery)).toBeUndefined();
    });
  });

  describe("referencesGames", () => {
    it("finds a games key at any depth, also under symbol keys", () => {
      expect(referencesGames({ [Op.or]: [{ homeTeamId: "t" }, { "$games.id$": "g" }] })).toBe(true);
      expect(referencesGames({ [Op.and]: [{ [Op.or]: [{ "$games.players.id$": "p" }] }] })).toBe(
        true
      );
    });

    it("finds a games column used through Op.col", () => {
      expect(referencesGames({ date: { [Op.gt]: { [Op.col]: "games.playedAt" } } })).toBe(true);
    });

    it("is false when nothing refers to games", () => {
      expect(referencesGames({ [Op.or]: [{ homeTeamId: "t" }, { id: { [Op.in]: "x" } }] })).toBe(
        false
      );
      expect(referencesGames(undefined)).toBe(false);
    });
  });
});
