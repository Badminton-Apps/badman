"use strict";

/**
 * For index migrations that build with CREATE INDEX CONCURRENTLY (AGENTS.md,
 * Database Migrations). Lives outside database/migrations so sequelize-cli
 * does not run it as a migration.
 *
 * A concurrent build that fails halfway leaves an invalid index behind, and
 * IF NOT EXISTS skips that index on the next attempt. database/config/config.js
 * retries every failed query, so without a check a failed build would be
 * retried, skipped, and the migration recorded as applied. The pre-flight check
 * in _shared-migrate.yml only finds it on the next deploy.
 */

/**
 * Runs one CREATE INDEX CONCURRENTLY statement without retries, then checks
 * that the index exists and is valid. Throws when it is not, so the migration
 * stops and is not recorded.
 *
 * @param {import('sequelize').QueryInterface} queryInterface
 * @param {string} schema the schema of the table, where Postgres puts the index
 * @param {string} name the index name used in the statement
 * @param {string} statement the full CREATE INDEX CONCURRENTLY IF NOT EXISTS statement
 */
async function createIndexConcurrently(queryInterface, schema, name, statement) {
  await queryInterface.sequelize.query(statement, { retry: { max: 1 } });

  const [rows] = await queryInterface.sequelize.query(
    `SELECT i.indisvalid AS valid
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = :schema AND c.relname = :name`,
    { replacements: { schema, name } }
  );
  if (rows.length === 0) {
    throw new Error(`Index ${schema}."${name}" was not created`);
  }
  if (!rows[0].valid) {
    throw new Error(
      `Index ${schema}."${name}" is invalid: an earlier build of it failed. ` +
        `Drop it with DROP INDEX CONCURRENTLY ${schema}."${name}"; and run the migration again.`
    );
  }
}

module.exports = { createIndexConcurrently };
