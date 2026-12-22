"use strict";

/**
 * BAD-475 (T059): slugs and federation keys stay unique among records that are not deleted.
 * Each unique constraint or index on these keys is replaced by a partial unique index
 * WHERE "deletedAt" IS NULL, so a soft-deleted record does not block an active one
 * (spec 041, FR-024, research R11). The models declare the same indexes, so sync() in tests
 * matches.
 *
 * Every new index is built before the old one is dropped, so the key is never unguarded.
 * CREATE INDEX CONCURRENTLY cannot run in a transaction: this migration opens none and sends
 * one statement per query() call (AGENTS.md, Database Migrations). Dropping a constraint, and
 * attaching one in down(), takes an ACCESS EXCLUSIVE lock on its table. Each of those runs in
 * its own short transaction with a 5 s lock_timeout, sent once (retry max 1), so it fails at
 * once when a long transaction (such as the daily ranking sync) holds the table, instead of
 * waiting with every query on that table queued behind it. The migration is safe to run again
 * after such a failure.
 *
 * Teams get no index on their federation link and season: the production copy has 13 pairs
 * that appear twice, so that index cannot be built (only the slug is unique on teams).
 *
 * down() rebuilds the full unique constraints. It fails when a deleted record and an active
 * one share a key; restore or remove one of them first.
 */

const { createIndexConcurrently, indexState } = require("../helpers/concurrent-index");

const ACTIVE = `"deletedAt" IS NULL`;

/**
 * new: the partial index. old: what it replaces, as a constraint (rebuilt by down) or as a
 * plain unique index. A stray copy (players_slug, only in production) is dropped and not
 * rebuilt, because the constraint next to it covers the same column.
 */
const INDEXES = [
  {
    schema: "public",
    table: "Clubs",
    name: "clubs_slug_active_key",
    columns: `("slug")`,
    old: [{ constraint: "Clubs_slug_key", columns: `("slug")` }],
  },
  {
    schema: "public",
    table: "Clubs",
    name: "clubs_name_club_id_active_key",
    columns: `("name", "clubId")`,
    old: [{ constraint: "club_number_unique", columns: `("name", "clubId")` }],
  },
  {
    schema: "public",
    table: "Players",
    name: "players_slug_active_key",
    columns: `("slug")`,
    old: [{ constraint: "Players_slug_key", columns: `("slug")` }, { stray: "players_slug" }],
  },
  {
    schema: "public",
    table: "Players",
    name: "players_name_member_id_active_key",
    columns: `("firstName", "lastName", "memberId")`,
    old: [
      {
        constraint: "Players_firstName_lastName_memberId_key",
        columns: `("firstName", "lastName", "memberId")`,
      },
    ],
  },
  {
    schema: "public",
    table: "Players",
    name: "players_sub_active_key",
    columns: `("sub")`,
    where: `"sub" IS NOT NULL AND ${ACTIVE}`,
    old: [{ index: "players_sub_unique_idx", columns: `("sub")`, where: `"sub" IS NOT NULL` }],
  },
  {
    schema: "public",
    table: "Teams",
    name: "teams_slug_active_key",
    columns: `("slug")`,
    old: [{ constraint: "Teams_slug_key", columns: `("slug")` }],
  },
  {
    schema: "event",
    table: "EventCompetitions",
    name: "event_competitions_slug_active_key",
    columns: `("slug")`,
    old: [{ constraint: "EventCompetitions_slug_key", columns: `("slug")` }],
  },
  {
    schema: "event",
    table: "EventCompetitions",
    name: "event_competitions_natural_active_key",
    columns: `("name", "season", "type", "visualCode")`,
    old: [
      {
        constraint: "EventCompetitions_unique_constraint",
        columns: `("name", "season", "type", "visualCode")`,
      },
    ],
  },
  {
    schema: "event",
    table: "EventTournaments",
    name: "event_tournaments_slug_active_key",
    columns: `("slug")`,
    old: [{ constraint: "EventTournaments_slug_key", columns: `("slug")` }],
  },
  {
    schema: "event",
    table: "EventTournaments",
    name: "event_tournaments_natural_active_key",
    columns: `("name", "firstDay", "visualCode")`,
    old: [
      {
        constraint: "EventTournaments_unique_constraint",
        columns: `("name", "firstDay", "visualCode")`,
      },
    ],
  },
];

const query = (queryInterface, sql) =>
  queryInterface.sequelize.query(sql, { retry: { max: 1 } });

async function constraintExists(queryInterface, schema, table, name) {
  const [rows] = await queryInterface.sequelize.query(
    `SELECT 1
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = :schema AND c.relname = :table AND con.conname = :name`,
    { replacements: { schema, table, name } }
  );
  return rows.length > 0;
}

/** Runs one ALTER TABLE in its own transaction, giving up after 5 s waiting for the lock. */
async function alterWithLockTimeout(queryInterface, sql) {
  await queryInterface.sequelize.transaction(async (transaction) => {
    const once = { transaction, retry: { max: 1 } };
    await queryInterface.sequelize.query(`SET LOCAL lock_timeout = '5s'`, once);
    await queryInterface.sequelize.query(sql, once);
  });
}

/** Builds a unique index; an invalid leftover of a failed run is dropped first. */
async function buildUnique(queryInterface, schema, table, name, columns, where) {
  if ((await indexState(queryInterface, schema, name)) === "invalid") {
    await query(queryInterface, `DROP INDEX CONCURRENTLY IF EXISTS ${schema}."${name}"`);
  }
  await createIndexConcurrently(
    queryInterface,
    schema,
    name,
    `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "${name}" ON ${schema}."${table}" ${columns}` +
      (where ? ` WHERE ${where}` : "")
  );
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Documentation only: sequelize-cli never wraps a migration in a transaction.
  useTransaction: false,

  up: async (queryInterface) => {
    for (const index of INDEXES) {
      const { schema, table, name, columns, where } = index;
      await buildUnique(queryInterface, schema, table, name, columns, where ?? ACTIVE);

      for (const old of index.old) {
        if (old.constraint) {
          if (await constraintExists(queryInterface, schema, table, old.constraint)) {
            await alterWithLockTimeout(
              queryInterface,
              `ALTER TABLE ${schema}."${table}" DROP CONSTRAINT "${old.constraint}"`
            );
          }
        } else {
          await query(
            queryInterface,
            `DROP INDEX CONCURRENTLY IF EXISTS ${schema}."${old.index ?? old.stray}"`
          );
        }
      }
    }
  },

  down: async (queryInterface) => {
    for (const index of [...INDEXES].reverse()) {
      const { schema, table, name } = index;

      for (const old of index.old) {
        if (old.constraint) {
          if (!(await constraintExists(queryInterface, schema, table, old.constraint))) {
            // Built as an index first, so the table is not locked while it builds.
            await buildUnique(queryInterface, schema, table, old.constraint, old.columns);
            await alterWithLockTimeout(
              queryInterface,
              `ALTER TABLE ${schema}."${table}" ADD CONSTRAINT "${old.constraint}" ` +
                `UNIQUE USING INDEX "${old.constraint}"`
            );
          }
        } else if (old.index) {
          await buildUnique(queryInterface, schema, table, old.index, old.columns, old.where);
        }
      }

      await query(queryInterface, `DROP INDEX CONCURRENTLY IF EXISTS ${schema}."${name}"`);
    }
  },
};
