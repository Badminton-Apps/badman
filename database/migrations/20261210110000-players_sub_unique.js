"use strict";

/**
 * BAD-468 (T020): one login links one player profile. A partial unique index on
 * Players.sub replaces the plain S2 index players_sub_idx.
 *
 * Before the index can be built, the rows it would refuse are cleared:
 * - placeholder logins ('' and 'N/A', written by older code) become NULL;
 * - logins linked to more than one profile are unlinked from all of them.
 *   Those people link their profile again through the profile claim flow.
 *   down() cannot restore these links.
 *
 * CREATE INDEX CONCURRENTLY cannot run in a transaction, so this migration opens
 * none and sends one statement per query() call (AGENTS.md, Database
 * Migrations). The old API keeps running during the migration and could link a
 * duplicate between the cleanup and the build; the build then fails and the
 * migration is not recorded. A local rerun drops the invalid index and tries
 * again. In CI the pre-flight invalid-index check stops the next run first:
 * drop it by hand (DROP INDEX CONCURRENTLY public."players_sub_unique_idx")
 * and rerun.
 *
 * The Player model turns placeholder logins into NULL on save, so the admin
 * player form cannot write them again (normaliseSub in player.model.ts).
 */

const { createIndexConcurrently } = require("../helpers/concurrent-index");

const UNIQUE = "players_sub_unique_idx";
const OLD = "players_sub_idx";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  useTransaction: false,

  up: async (queryInterface) => {
    const query = (sql) => queryInterface.sequelize.query(sql, { retry: { max: 1 } });

    // A failed earlier run may have left an invalid index that IF NOT EXISTS would skip.
    const [leftover] = await queryInterface.sequelize.query(
      `SELECT i.indisvalid AS valid
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = :name`,
      { replacements: { name: UNIQUE } }
    );
    if (leftover.length > 0 && !leftover[0].valid) {
      await query(`DROP INDEX CONCURRENTLY IF EXISTS public."${UNIQUE}"`);
    }

    await query(`UPDATE public."Players" SET "sub" = NULL WHERE btrim("sub") IN ('', 'N/A')`);
    await query(
      `UPDATE public."Players" SET "sub" = NULL
        WHERE "sub" IN (
          SELECT "sub" FROM public."Players"
           WHERE "sub" IS NOT NULL
           GROUP BY "sub"
          HAVING count(*) > 1
        )`
    );

    await createIndexConcurrently(
      queryInterface,
      "public",
      UNIQUE,
      `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "${UNIQUE}" ON public."Players" ("sub") WHERE "sub" IS NOT NULL`
    );
    await query(`DROP INDEX CONCURRENTLY IF EXISTS public."${OLD}"`);
  },

  down: async (queryInterface) => {
    await createIndexConcurrently(
      queryInterface,
      "public",
      OLD,
      `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${OLD}" ON public."Players" ("sub") WHERE "sub" IS NOT NULL`
    );
    await queryInterface.sequelize.query(`DROP INDEX CONCURRENTLY IF EXISTS public."${UNIQUE}"`);
  },
};
