"use strict";

/**
 * BAD-497: one player list per team and season, filled from line-ups.
 *
 * Adds "addedVia" to the team player list: MANUAL (added by the club, the default and what every
 * existing row is) or LINEUP (put on a line-up). Only a player who joined through a line-up
 * leaves the list again when taken off that line-up before the encounter.
 *
 * Then puts everyone on a saved line-up of the latest season with line-ups on their team's list,
 * as LINEUP, so the season in progress behaves as if the rule had always applied. Players
 * already on the list keep their row; an ended row of such a player is opened again (its "end"
 * cleared). Deleted teams and players are left out. The regular/backup split ("membershipType") stays in
 * the table for now; nothing reads it any more.
 *
 * The column has a constant default, so adding it only changes the catalog. Like the earlier
 * migrations, the table is locked first with a 5 s lock_timeout, so a long transaction (such as
 * the daily ranking sync) makes it fail at once instead of blocking every query behind it; run
 * it again then. Every query is sent once (retry max 1): database/config/config.js retries
 * failed queries, and a retry inside the aborted transaction would hide the lock timeout.
 */

const TABLE = { schema: "public", tableName: "TeamPlayerMemberships" };
const ENUM = "enum_TeamPlayerMemberships_addedVia";

// Everyone on a saved line-up of the latest season with line-ups (also the line-up kept from the
// start, BAD-494), for teams and players that are not deleted (BAD-475).
const LINEUP_PLAYERS = `
  SELECT DISTINCT lineup."teamId", lineup."playerId"
  FROM (
    SELECT a."teamId", place."playerId"::uuid AS "playerId"
    FROM "personal"."Assemblies" a
    JOIN "public"."Teams" t ON t."id" = a."teamId" AND t."deletedAt" IS NULL
    CROSS JOIN LATERAL unnest(ARRAY[a."assembly"::jsonb, a."startAssembly"::jsonb]) AS lu(doc)
    CROSS JOIN LATERAL (
      SELECT lu.doc ->> key AS "playerId"
      FROM unnest(ARRAY['single1', 'single2', 'single3', 'single4']) AS key
      UNION ALL
      SELECT jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(lu.doc -> key) = 'array' THEN lu.doc -> key ELSE '[]'::jsonb END
      )
      FROM unnest(ARRAY['double1', 'double2', 'double3', 'double4', 'subtitudes']) AS key
    ) place
    WHERE lu.doc IS NOT NULL
      AND t."season" = (
        SELECT MAX(t2."season")
        FROM "personal"."Assemblies" a2
        JOIN "public"."Teams" t2 ON t2."id" = a2."teamId"
      )
      AND place."playerId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) lineup
  JOIN "public"."Players" p ON p."id" = lineup."playerId" AND p."deletedAt" IS NULL
`;

// A line-up player whose row was ended (the old enrollment save set "end") is on the list again.
const REOPEN = `
  UPDATE "public"."TeamPlayerMemberships" m
  SET "end" = NULL, "updatedAt" = NOW()
  FROM (${LINEUP_PLAYERS}) lineup
  WHERE m."teamId" = lineup."teamId" AND m."playerId" = lineup."playerId" AND m."end" IS NOT NULL
`;

// Line-up players who are not on the list join it.
const BACKFILL = `
  INSERT INTO "public"."TeamPlayerMemberships"
    ("id", "playerId", "teamId", "start", "membershipType", "addedVia", "createdAt", "updatedAt")
  SELECT gen_random_uuid(), lineup."playerId", lineup."teamId", NOW(), 'REGULAR', 'LINEUP', NOW(), NOW()
  FROM (${LINEUP_PLAYERS}) lineup
  WHERE NOT EXISTS (
    SELECT 1 FROM "public"."TeamPlayerMemberships" m
    WHERE m."teamId" = lineup."teamId" AND m."playerId" = lineup."playerId"
  )
`;

async function withLockedTable(queryInterface, work) {
  return queryInterface.sequelize.transaction(async (transaction) => {
    const once = { transaction, retry: { max: 1 } };
    await queryInterface.sequelize.query(`SET LOCAL lock_timeout = '5s'`, once);
    await queryInterface.sequelize.query(
      `LOCK TABLE "${TABLE.schema}"."${TABLE.tableName}" IN ACCESS EXCLUSIVE MODE`,
      once
    );
    await work(once);
  });
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await withLockedTable(queryInterface, async (once) => {
      await queryInterface.addColumn(
        TABLE,
        "addedVia",
        {
          type: Sequelize.ENUM("MANUAL", "LINEUP"),
          allowNull: false,
          defaultValue: "MANUAL",
        },
        once
      );
      await queryInterface.sequelize.query(REOPEN, once);
      await queryInterface.sequelize.query(BACKFILL, once);
    });
  },

  down: async (queryInterface) => {
    await withLockedTable(queryInterface, async (once) => {
      // Players who are only on a list through a line-up were not on it before this migration.
      await queryInterface.sequelize.query(
        `DELETE FROM "public"."TeamPlayerMemberships" WHERE "addedVia" = 'LINEUP'`,
        once
      );
      await queryInterface.removeColumn(TABLE, "addedVia", once);
      await queryInterface.sequelize.query(`DROP TYPE IF EXISTS "public"."${ENUM}"`, once);
    });
  },
};
