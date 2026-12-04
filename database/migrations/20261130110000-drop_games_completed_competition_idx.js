"use strict";

/**
 * S2 (BAD-414, research C1): drop games_completed_competition_idx, added by
 * 20260612000000-add_player_encounter_lookup_indexes.js for the dashboard query
 * of PR #1052. The rewritten query counts completed games only for the
 * player's own encounters, through game_parent_index ("linkId", "linkType"),
 * so nothing uses this partial index and it only costs a write on every game.
 *
 * The other four indexes of that migration (game leader, temporary captains,
 * team captain) stay: the rewritten query starts from them.
 *
 * Same rules as the other index migrations: CONCURRENTLY, no transaction, one
 * statement per query() call, and down checks the index after its build.
 */

const { createIndexConcurrently } = require("../helpers/concurrent-index");

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Documentation only, like the earlier index migrations: sequelize-cli never
  // wraps a migration in a transaction.
  useTransaction: false,

  up: async (queryInterface) => {
    await queryInterface.sequelize.query(
      `DROP INDEX CONCURRENTLY IF EXISTS event."games_completed_competition_idx"`
    );
  },

  down: async (queryInterface) => {
    await createIndexConcurrently(
      queryInterface,
      "event",
      "games_completed_competition_idx",
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "games_completed_competition_idx"
       ON event."Games" ("linkId")
       WHERE "linkType" = 'competition' AND "winner" IS NOT NULL AND "winner" != 0`
    );
  },
};
