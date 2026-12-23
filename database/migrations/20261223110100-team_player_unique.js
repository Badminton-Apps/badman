"use strict";

/**
 * BAD-497: a player is on a team's list at most once.
 *
 * Line-up saves now add players to the list. They run in a transaction that locks the team row,
 * and this unique index backs that up: a second row for the same team and player is refused.
 * The production copy had no such duplicates on 2026-12-23; any that exist are removed first,
 * keeping one row per pair (a MANUAL row before a LINEUP one, an open row before an ended one,
 * then the oldest).
 *
 * CREATE INDEX CONCURRENTLY cannot run in a transaction (AGENTS.md, Database Migrations), so
 * this migration opens none and sends one statement per query() call. createIndexConcurrently
 * checks the index afterwards: when a duplicate was inserted between the clean-up and the build,
 * the build fails and leaves an invalid index; drop it and run the migration again.
 * The model declares the same index (TeamPlayerMembership.playerId / teamId).
 */

const { createIndexConcurrently } = require("../helpers/concurrent-index");

const NAME = "team_player_memberships_player_team_key";

const REMOVE_DUPLICATES = `
  DELETE FROM "public"."TeamPlayerMemberships" m
  USING (
    SELECT "id", row_number() OVER (
      PARTITION BY "teamId", "playerId"
      ORDER BY ("addedVia" = 'MANUAL') DESC, ("end" IS NULL) DESC, "start", "createdAt", "id"
    ) AS rn
    FROM "public"."TeamPlayerMemberships"
  ) ranked
  WHERE m."id" = ranked."id" AND ranked.rn > 1
`;

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  useTransaction: false,

  up: async (queryInterface) => {
    await queryInterface.sequelize.query(REMOVE_DUPLICATES, { retry: { max: 1 } });
    await createIndexConcurrently(
      queryInterface,
      "public",
      NAME,
      `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "${NAME}" ON "public"."TeamPlayerMemberships" ("playerId", "teamId")`
    );
  },

  down: async (queryInterface) => {
    // Removed duplicates are not restored.
    await queryInterface.sequelize.query(`DROP INDEX CONCURRENTLY IF EXISTS "public"."${NAME}"`, {
      retry: { max: 1 },
    });
  },
};
