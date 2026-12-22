"use strict";

/**
 * BAD-472 (S4 slice 7, specs/041-s4-authorization-hygiene research R10): deletes no longer
 * remove history that only refers to the deleted record.
 *
 * - SET NULL: the players who entered, accepted or led an encounter, a team's captain, the
 *   player of an audit entry, a team's preferred locations, an encounter's (original) location,
 *   the location of a proposed date and the court of a game. Deleting the player, location or
 *   court keeps the row and clears the reference.
 * - RESTRICT: a team's club and an encounter's home and away team. A club with teams, or a team
 *   with encounters, can no longer be deleted.
 *
 * Every key was ON DELETE CASCADE. ON UPDATE stays CASCADE. Constraint names can differ between
 * long-lived databases, so each key is looked up in pg_constraint by table, column and referenced
 * table, dropped, and added again as "<table>_<column>_fkey". Running `up` twice gives the same
 * result. All columns are nullable, and the production copy has no rows that point to a missing
 * record, so adding the keys again cannot fail on existing data.
 *
 * Adding a key checks the whole table (Games is the largest). The migration first takes an
 * ACCESS EXCLUSIVE lock on all nine tables in one statement and holds them until the commit
 * (under a second on the production copy). With a 5 s lock_timeout it fails at once when a long
 * transaction (such as the daily ranking sync) holds one of them, instead of holding some locks
 * while it waits for the others and blocking every query behind it; run it again then. Every
 * query is sent once (retry max 1): database/config/config.js retries failed queries, and a retry
 * inside the aborted transaction would hide the lock timeout behind "current transaction is
 * aborted". Declared on the models as well.
 */

const KEYS = [
  ["event", "EncounterCompetitions", "enteredById", "public", "Players", "SET NULL"],
  ["event", "EncounterCompetitions", "acceptedById", "public", "Players", "SET NULL"],
  ["event", "EncounterCompetitions", "gameLeaderId", "public", "Players", "SET NULL"],
  ["public", "Teams", "captainId", "public", "Players", "SET NULL"],
  ["system", "Logs", "playerId", "public", "Players", "SET NULL"],
  ["public", "Teams", "prefferedLocationId", "event", "Locations", "SET NULL"],
  ["public", "Teams", "prefferedLocation2Id", "event", "Locations", "SET NULL"],
  ["event", "EncounterCompetitions", "locationId", "event", "Locations", "SET NULL"],
  ["event", "EncounterCompetitions", "originalLocationId", "event", "Locations", "SET NULL"],
  ["event", "EncounterChangeDates", "locationId", "event", "Locations", "SET NULL"],
  ["event", "Games", "courtId", "event", "Courts", "SET NULL"],
  ["public", "Teams", "clubId", "public", "Clubs", "RESTRICT"],
  ["event", "EncounterCompetitions", "homeTeamId", "public", "Teams", "RESTRICT"],
  ["event", "EncounterCompetitions", "awayTeamId", "public", "Teams", "RESTRICT"],
];

const TABLES = [
  ...new Set(
    KEYS.flatMap(([schema, table, , refSchema, refTable]) => [
      `"${schema}"."${table}"`,
      `"${refSchema}"."${refTable}"`,
    ])
  ),
];

async function setDeleteActions(queryInterface, actionFor) {
  return queryInterface.sequelize.transaction(async (transaction) => {
    const once = { transaction, retry: { max: 1 } };
    await queryInterface.sequelize.query(`SET LOCAL lock_timeout = '5s'`, once);
    await queryInterface.sequelize.query(
      `LOCK TABLE ${TABLES.join(", ")} IN ACCESS EXCLUSIVE MODE`,
      once
    );

    for (const [schema, table, column, refSchema, refTable, after] of KEYS) {
      const [existing] = await queryInterface.sequelize.query(
        `SELECT con.conname
           FROM pg_constraint con
           JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = con.conkey[1]
          WHERE con.contype = 'f'
            AND con.conrelid = to_regclass(:table)
            AND con.confrelid = to_regclass(:refTable)
            AND array_length(con.conkey, 1) = 1
            AND a.attname = :column`,
        {
          replacements: {
            table: `"${schema}"."${table}"`,
            refTable: `"${refSchema}"."${refTable}"`,
            column,
          },
          ...once,
        }
      );

      for (const { conname } of existing) {
        await queryInterface.sequelize.query(
          `ALTER TABLE "${schema}"."${table}" DROP CONSTRAINT "${conname}"`,
          once
        );
      }

      await queryInterface.sequelize.query(
        `ALTER TABLE "${schema}"."${table}"
           ADD CONSTRAINT "${table}_${column}_fkey"
           FOREIGN KEY ("${column}") REFERENCES "${refSchema}"."${refTable}" (id)
           ON UPDATE CASCADE ON DELETE ${actionFor(after)}`,
        once
      );
    }
  });
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    await setDeleteActions(queryInterface, (after) => after);
  },

  async down(queryInterface) {
    await setDeleteActions(queryInterface, () => "CASCADE");
  },
};
