"use strict";

/**
 * S2 (BAD-412): indexes for lookups that read whole tables in production.
 * Candidates and before/after measurements: specs/040-s2-slow-queries/research.md
 * (group A). The model declarations build the same indexes for sync() in tests
 * (packages/backend-database/src/models/s2-indexes.spec.ts).
 *
 * CREATE INDEX CONCURRENTLY does not lock the table, but it cannot run inside a
 * transaction block. So this migration opens no transaction and sends one
 * statement per query() call (a string with several statements runs as one
 * transaction). A build that fails leaves an invalid index that IF NOT EXISTS
 * would skip on a retry, so createIndexConcurrently checks every index after
 * its build and stops the migration on an invalid one.
 */

const { createIndexConcurrently } = require("../helpers/concurrent-index");

const INDEXES = [
  // Every authenticated request looks the user up by Auth0 subject. Not unique:
  // production has a few duplicate subjects.
  ["public", "players_sub_idx", `public."Players" ("sub") WHERE "sub" IS NOT NULL`],
  // GetNotifications, polled every 30 seconds by every logged-in user.
  [
    "personal",
    "notifications_unread_send_to_idx",
    `personal."Notifications" ("sendToId") WHERE "read" = false`,
  ],
  ["event", "entries_team_idx", `event."Entries" ("teamId")`],
  ["event", "entries_draw_idx", `event."Entries" ("drawId")`],
  ["event", "entries_sub_event_idx", `event."Entries" ("subEventId")`],
  ["event", "standings_entry_idx", `event."Standings" ("entryId")`],
  ["event", "encounter_competitions_draw_idx", `event."EncounterCompetitions" ("drawId")`],
  [
    "event",
    "encounter_competitions_home_team_date_idx",
    `event."EncounterCompetitions" ("homeTeamId", "date")`,
  ],
  [
    "event",
    "encounter_competitions_away_team_date_idx",
    `event."EncounterCompetitions" ("awayTeamId", "date")`,
  ],
  ["personal", "assemblies_encounter_idx", `personal."Assemblies" ("encounterId")`],
  [
    "event",
    "encounter_changes_encounter_created_idx",
    `event."EncounterChanges" ("encounterId", "createdAt" DESC)`,
  ],
  [
    "event",
    "encounter_change_dates_change_idx",
    `event."EncounterChangeDates" ("encounterChangeId")`,
  ],
  ["public", "team_player_memberships_team_idx", `public."TeamPlayerMemberships" ("teamId")`],
  ["public", "club_player_memberships_club_idx", `public."ClubPlayerMemberships" ("clubId")`],
  // Ranking recalculation per period (workers).
  ["event", "games_played_at_idx", `event."Games" ("playedAt")`],
  [
    "ranking",
    "ranking_points_system_date_idx",
    `ranking."RankingPoints" ("systemId", "rankingDate")`,
  ],
];

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  // Documentation only, like the earlier index migrations: sequelize-cli never
  // wraps a migration in a transaction.
  useTransaction: false,

  up: async (queryInterface) => {
    for (const [schema, name, definition] of INDEXES) {
      await createIndexConcurrently(
        queryInterface,
        schema,
        name,
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${name}" ON ${definition}`
      );
    }
  },

  down: async (queryInterface) => {
    for (const [schema, name] of [...INDEXES].reverse()) {
      await queryInterface.sequelize.query(`DROP INDEX CONCURRENTLY IF EXISTS ${schema}."${name}"`);
    }
  },
};
