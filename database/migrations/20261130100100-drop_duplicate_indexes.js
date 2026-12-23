"use strict";

/**
 * S2 (BAD-412): drop indexes that duplicate another index and only cost time on
 * every write. Research A10 in specs/040-s2-slow-queries/research.md:
 *
 * - players_id and players_slug are identical to Players_pkey and
 *   Players_slug_key. No foreign key depends on them (all use Players_pkey).
 * - lastPlaces_ranking_index is identical to lastPlaces_unique_constraint, which
 *   backs the UNIQUE constraint and stays.
 * - ranking_index (playerId, systemId) is a prefix of the unique
 *   places_system_index (playerId, systemId, rankingDate), which serves the same
 *   lookups; dropping it saves 62 MB on the largest table.
 *
 * Same rules as 20261130100000-add_s2_missing_indexes.js: no transaction, one
 * statement per query() call. down recreates the indexes as they are in
 * production, and checks each one after its build.
 */

const { createIndexConcurrently } = require("../helpers/concurrent-index");

const DROPPED = [
  ["public", "players_id", `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "players_id" ON public."Players" ("id")`],
  [
    "public",
    "players_slug",
    `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "players_slug" ON public."Players" ("slug")`,
  ],
  [
    "ranking",
    "lastPlaces_ranking_index",
    `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "lastPlaces_ranking_index" ON ranking."RankingLastPlaces" ("playerId", "systemId")`,
  ],
  [
    "ranking",
    "ranking_index",
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS "ranking_index" ON ranking."RankingPlaces" ("playerId", "systemId")`,
  ],
];

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Documentation only, like the earlier index migrations: sequelize-cli never
  // wraps a migration in a transaction.
  useTransaction: false,

  up: async (queryInterface) => {
    for (const [schema, name] of DROPPED) {
      await queryInterface.sequelize.query(`DROP INDEX CONCURRENTLY IF EXISTS ${schema}."${name}"`);
    }
  },

  down: async (queryInterface) => {
    for (const [schema, name, recreate] of DROPPED) {
      await createIndexConcurrently(queryInterface, schema, name, recreate);
    }
  },
};
