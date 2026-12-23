import { Op } from "sequelize";
import {
  gamePlayerFilterAsSubquery,
  orderReferencesGames,
  referencesGames,
} from "./encounter-filters";

/**
 * The player calendar filters encounters on "$games.players.id$", which needs a
 * join with games and players (BAD-414, S2 research C3, second part). These
 * helpers turn that filter into "id IN (subquery)" so the join can go.
 */
describe("encounter filters", () => {
  const subquery = (ids: string[]) => `subquery(${ids.join(",")})`;
  const P1 = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
  const P2 = "b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a12";

  describe("gamePlayerFilterAsSubquery", () => {
    it("replaces the game player filter inside Op.or with an id subquery", () => {
      const date = { [Op.gte]: new Date("2026-10-01") };
      const where = {
        date,
        [Op.or]: [{ homeTeamId: ["team-1"] }, { gameLeaderId: P1 }, { "$games.players.id$": P1 }],
      };

      const result = gamePlayerFilterAsSubquery(where, subquery);

      expect(result).toEqual({
        date,
        [Op.or]: [
          { homeTeamId: ["team-1"] },
          { gameLeaderId: P1 },
          { id: { [Op.in]: `subquery(${P1})` } },
        ],
      });
      // The input is left as it was.
      expect(where[Op.or][2]).toEqual({ "$games.players.id$": P1 });
    });

    it("takes a list of players", () => {
      expect(gamePlayerFilterAsSubquery({ "$games.players.id$": [P1, P2] }, subquery)).toEqual({
        id: { [Op.in]: `subquery(${P1},${P2})` },
      });
    });

    it("keeps forms it does not understand, so the caller still joins", () => {
      const operator = { "$games.players.id$": { [Op.ne]: P1 } };
      const withId = { id: "encounter-1", "$games.players.id$": P1 };

      expect(gamePlayerFilterAsSubquery(operator, subquery)).toEqual(operator);
      expect(gamePlayerFilterAsSubquery(withId, subquery)).toEqual(withId);
    });

    it("only rewrites real ids: an empty, invalid or missing id keeps the join as before", () => {
      for (const value of ["", "player-1", [], [P1, "x"], null]) {
        const where = { [Op.or]: [{ "$games.players.id$": value }] };
        expect(gamePlayerFilterAsSubquery(where, subquery)).toEqual(where);
      }
    });

    it("does not rewrite under Op.not, where the subquery would change the meaning", () => {
      const where = { [Op.not]: { "$games.players.id$": P1 } };

      expect(gamePlayerFilterAsSubquery(where, subquery)).toEqual(where);
    });

    it("rewrites at any depth and accepts objects without a prototype", () => {
      const inner = Object.assign(Object.create(null), { "$games.players.id$": P1 });
      const where = { [Op.and]: [{ [Op.or]: [{ homeTeamId: "t" }, inner] }] };

      expect(gamePlayerFilterAsSubquery(where, subquery)).toEqual({
        [Op.and]: [{ [Op.or]: [{ homeTeamId: "t" }, { id: { [Op.in]: `subquery(${P1})` } }] }],
      });
    });

    it("leaves another games condition in place, so the caller keeps the original filter", () => {
      const result = gamePlayerFilterAsSubquery(
        { "$games.players.id$": P1, "$games.winner$": 1 },
        subquery
      );

      expect(referencesGames(result)).toBe(true);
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

    it("finds the alias form with ->", () => {
      expect(referencesGames({ "$games->players.id$": "p" })).toBe(true);
      expect(referencesGames({ date: { [Op.col]: "games->players.id" } })).toBe(true);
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

  describe("orderReferencesGames", () => {
    it("finds an order on a games column, with or without $", () => {
      expect(orderReferencesGames([{ field: "$games.playedAt$" }])).toBe(true);
      expect(orderReferencesGames([{ field: "date" }, { field: "games->players.id" }])).toBe(true);
    });

    it("is false for other fields or no order", () => {
      expect(orderReferencesGames([{ field: "date" }, { field: "gamesCount" }])).toBe(false);
      expect(orderReferencesGames(undefined)).toBe(false);
    });
  });
});
