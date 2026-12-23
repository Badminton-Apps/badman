"use strict";

/**
 * BAD-506: removing a competition or tournament (a soft delete since BAD-475) also hides what
 * belongs to it, as the hard delete did before: its sub-events, draws, encounters, games and
 * entries. They get a "deletedAt" column, set to the event's own "deletedAt" when the event is
 * removed and cleared again when it is restored. Hidden games no longer count for the ranking.
 * No "deletedById": the event keeps who removed it.
 *
 * Adding a nullable column without a default only changes the catalog, so this is quick on
 * the production tables. No index: the queries reach these rows through their existing indexes
 * and only add "deletedAt" IS NULL to the rows they already read.
 *
 * Each ADD COLUMN takes an ACCESS EXCLUSIVE lock that is held until the commit. Like
 * 20261223100000-soft_delete_columns.js, the migration first locks all seven tables in one
 * statement, with a 5 s lock_timeout: when a long transaction (such as the daily ranking sync)
 * holds one of them, it fails at once instead of holding some locks while it waits for the
 * others and blocking every query behind it; run it again then. Every query is sent once
 * (retry max 1): database/config/config.js retries failed queries, and a retry inside the
 * aborted transaction would hide the lock timeout behind "current transaction is aborted".
 *
 * After the commit, ANALYZE gives the planner statistics for the new columns: without them it
 * assumes 0.5% of the rows match "deletedAt" IS NULL, and autoanalyze waits for ~10% of
 * Games (~110k rows) to change. The six tables of BAD-475 (20261223100000) had the same gap,
 * so they are analyzed here too. ANALYZE only takes a SHARE UPDATE EXCLUSIVE lock (reads and
 * writes go on) and takes seconds.
 *
 * `down` refuses while a removed event's tree is hidden: dropping the columns would show those
 * rows again and their games would count for the ranking while the event stays removed.
 * Restore the events first (or accept that, and clear "deletedAt" by hand).
 */

const TABLES = [
  { schema: "event", tableName: "SubEventCompetitions" },
  { schema: "event", tableName: "SubEventTournaments" },
  { schema: "event", tableName: "DrawCompetitions" },
  { schema: "event", tableName: "DrawTournaments" },
  { schema: "event", tableName: "EncounterCompetitions" },
  { schema: "event", tableName: "Games" },
  { schema: "event", tableName: "Entries" },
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

const ANALYZED = [
  ...TABLES,
  { schema: "public", tableName: "Clubs" },
  { schema: "public", tableName: "Players" },
  { schema: "public", tableName: "Teams" },
  { schema: "event", tableName: "Locations" },
  { schema: "event", tableName: "EventCompetitions" },
  { schema: "event", tableName: "EventTournaments" },
];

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
      }
    });
    // Outside the transaction, one statement per table.
    for (const t of ANALYZED) {
      await queryInterface.sequelize.query(`ANALYZE "${t.schema}"."${t.tableName}"`);
    }
  },

  down: async (queryInterface) => {
    await withLockedTables(queryInterface, async (once) => {
      const [[{ hidden }]] = await queryInterface.sequelize.query(
        `SELECT ${TABLES.map(
          (t) => `(SELECT count(*) FROM "${t.schema}"."${t.tableName}" WHERE "deletedAt" IS NOT NULL)`
        ).join(" + ")} AS hidden`,
        once
      );
      if (Number(hidden) > 0) {
        throw new Error(
          `${hidden} rows of removed events are hidden. Dropping "deletedAt" would show them again ` +
            "and their games would count for the ranking. Restore those events first."
        );
      }
      for (const table of TABLES) {
        await queryInterface.removeColumn(table, "deletedAt", once);
      }
    });
  },
};
