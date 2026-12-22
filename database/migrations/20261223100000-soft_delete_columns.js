"use strict";

/**
 * BAD-475 (T059): soft delete for clubs, players, teams, locations, competition events and
 * tournament events. "deletedAt" marks a record as deleted (Sequelize paranoid models);
 * "deletedById" keeps the player who deleted it. No foreign key on "deletedById": like the
 * actor id in an audit entry, it stays when that player is removed.
 *
 * Adding a nullable column without a default only changes the catalog, so this is quick on
 * the production tables. The partial unique indexes are in the next migration, which cannot
 * run in a transaction.
 *
 * Each ADD COLUMN takes an ACCESS EXCLUSIVE lock that is held until the commit. Like
 * 20261222100000-safe_delete_foreign_keys.js, the migration first locks all six tables in one
 * statement, with a 5 s lock_timeout: when a long transaction (such as the daily ranking sync)
 * holds one of them, it fails at once instead of holding some locks while it waits for the
 * others and blocking every query behind it; run it again then. Every query is sent once
 * (retry max 1): database/config/config.js retries failed queries, and a retry inside the
 * aborted transaction would hide the lock timeout behind "current transaction is aborted".
 */

const TABLES = [
  { schema: "public", tableName: "Clubs" },
  { schema: "public", tableName: "Players" },
  { schema: "public", tableName: "Teams" },
  { schema: "event", tableName: "Locations" },
  { schema: "event", tableName: "EventCompetitions" },
  { schema: "event", tableName: "EventTournaments" },
];

async function withLockedTables(queryInterface, work) {
  return queryInterface.sequelize.transaction(async (transaction) => {
    const once = { transaction, retry: { max: 1 } };
    await queryInterface.sequelize.query(`SET LOCAL lock_timeout = '5s'`, once);
    await queryInterface.sequelize.query(
      `LOCK TABLE ${TABLES.map((t) => `"${t.schema}"."${t.tableName}"`).join(", ")} IN ACCESS EXCLUSIVE MODE`,
      once
    );
    await work(once);
  });
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await withLockedTables(queryInterface, async (once) => {
      for (const table of TABLES) {
        await queryInterface.addColumn(
          table,
          "deletedAt",
          { type: Sequelize.DATE, allowNull: true },
          once
        );
        await queryInterface.addColumn(
          table,
          "deletedById",
          { type: Sequelize.UUID, allowNull: true },
          once
        );
      }
    });
  },

  down: async (queryInterface) => {
    await withLockedTables(queryInterface, async (once) => {
      for (const table of TABLES) {
        await queryInterface.removeColumn(table, "deletedById", once);
        await queryInterface.removeColumn(table, "deletedAt", once);
      }
    });
  },
};
