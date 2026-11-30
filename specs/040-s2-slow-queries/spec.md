# Feature Specification: Fix Slow Queries and Missing Indexes on Critical Paths

**Feature Branch**: `docs/bad-411-s2-slow-queries-spec` (spec); implementation branches per ticket off `feat/refactor`
**Created**: 2026-11-25
**Status**: Draft
**Tickets**: parent BAD-360; BAD-411 (measurement, this spec), BAD-412 (US1 indexes), BAD-413 (US2 pool), BAD-414 (US3 rewrites), BAD-415 (US4 N+1), BAD-416 (US5 sync worker), BAD-417 (US6 ranking workers), BAD-418 (report); BAD-356 (PR #1052, the base for C1)
**Input**: User description: "S2 of the backend refactor: find the queries that cost the most time in production, fix them, and show a before and after measurement for every fix."

## Context

Badman runs on one small PostgreSQL 16 server (4 GB of data, 256 MB `shared_buffers`, 100 connections). The API, the sync worker and the ranking workers share it. Nobody had measured where database time goes. This spec records that measurement, the list of fixes it leads to, and how each fix proves its gain.

### Sources

| Source | What it shows | Period |
| --- | --- | --- |
| Sentry performance traces (project `backend`) | Duration per GraphQL operation and per database query, for 10% of API requests (counts below are extrapolated to all requests). The workers send no traces. | 30 days up to 2026-11-25 |
| Production statistics views (`pg_stat_user_tables`, `pg_stat_user_indexes`, `pg_settings`) | Sequential vs index scans per table, index usage and size, server settings. Read-only. `pg_stat_statements` is loaded on the server but the extension is not created in the database, so per-query totals are not available. | Since the last server start, 2026-04-08 |
| Code audit | Per-row queries (N+1), missing indexes, repeated work, for the API and the workers | `feat/refactor` at 6e73b9c2c |
| Local copy of production data | Where before and after are measured (see [Measurement method](#measurement-method)) | Dump of 2026-11-25 |

### What production shows

**Slowest GraphQL operations** (Sentry, 30 days):

| Operation | Requests | Average | p95 | Where the time goes |
| --- | --- | --- | --- | --- |
| `PlayerEncounterCompetitions` (dashboard) | 10.6k | 2.8 s | 4.4 s | One raw query with eight OR branches over six joins and a correlated count per encounter |
| `GetClubTeams` | 7.8k | 1.5 s | 3.4 s | The enrollment ranking lookup (`DISTINCT ON` over all ranking places of 25–50 players): 1–2 s per call |
| `Encounters` (calendars) | 21.6k | 440 ms | 990 ms | Per-encounter lookups (location, games, players, changes): 20–27 ms each |
| `RecentEncounters`, `Search`, `GetPlayerInfo`, `EncounterAlerts`, `SearchPlayer` | 7k–19k each | 130–240 ms | 390–650 ms | Mixed |
| `GetNotifications` | 443k | 34 ms | 58 ms | Cheap per call, but polled every 30 seconds by every logged-in user |

**New database connections**: 103k `pg.connect` spans at 73 ms each (SSL setup plus two `SET` statements). The API configures no connection pool, so Sequelize uses its defaults: at most 5 connections, and idle connections close after 10 seconds.

**Tables read in full** (production statistics, since 2026-04-08). These tables have no index other than their primary key:

| Table | Rows | Sequential scans | Rows read by them | Filtered on |
| --- | --- | --- | --- | --- |
| `event."Entries"` | 285k | 8.0M | 1.07 trillion | `teamId`, `drawId`, `subEventId` |
| `event."Standings"` | 285k | 4.0M | 755 billion | `entryId` |
| `public."Players"` | 95k | 9.1M | 404 billion | `sub` (every authenticated request) |
| `personal."Notifications"` | 51k | 4.0M | 194 billion | `sendToId`, `read` |
| `event."EncounterCompetitions"` | 91k | 2.4M | 180 billion | `drawId`, `homeTeamId`, `awayTeamId`, `date` |
| `personal."Assemblies"` | 13k | 12.0M | 110 billion | `encounterId` |
| `event."EncounterChangeDates"` | 13k | 3.4M | 39 billion | `encounterChangeId` |
| `public."TeamPlayerMemberships"` | 24k | 134k | 2.8 billion | `teamId` |

**Duplicate indexes** (they cost time on every write):

- `Players` has `players_id` (same as the primary key) and `players_slug` (same as `Players_slug_key`). No foreign key depends on either: all foreign keys to `Players` use `Players_pkey`.
- `RankingLastPlaces` has two unique indexes on `(playerId, systemId)`: `lastPlaces_unique_constraint`, which backs a UNIQUE constraint and stays, and `lastPlaces_ranking_index`, a plain unique index, which goes.
- On `RankingPlaces` (4.8M rows, 2 GB), `ranking_index (playerId, systemId)` is a prefix of `places_system_index (playerId, systemId, rankingDate)`.
- The model decorators describe `ranking_index` as `(rankingDate, playerId, systemId)`; production has `(playerId, systemId)` (checked on the copy).

## Measurement method

Every fix is measured before and after, on the same data, with the same parameters.

1. **Where**: a local copy of production (`badman_prod_copy`), restored from a `pg_dump` of 2026-11-25 into the local PostgreSQL 16 container, followed by `ANALYZE`. The copy has production's planner settings (`random_page_cost = 1.1`, `work_mem = 6815kB`, `effective_cache_size = 768MB`). `shared_buffers` stays at the local 128 MB.
2. **Single query**: `EXPLAIN (ANALYZE, BUFFERS)` with parameters taken from production traffic. Each query runs five times; the median of the last four (warm cache) counts. Pages read (`shared hit + read`) are reported next to milliseconds, because they do not depend on the machine.
3. **Per request (N+1)**: the local API runs against the copy; we count the queries and total time per GraphQL request.
4. **Same answers**: a rewritten query is run next to the old one for a sample of real players or entities; any difference is a bug or a documented, deliberate change.
5. **In production, after deploy**: Sentry averages and p95 per operation, and a second snapshot of the statistics views, compared with the snapshot of 2026-11-25.

Absolute times on a laptop are lower than on the production server. The report shows them, but the relative gain and the pages read are the numbers to compare.

The copy holds personal data. It stays on the developer's machine, outside the repository, and is deleted when S2 is finished. No worker runs against it (the sync and retry jobs would push scores to Visual).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Pages that read whole tables use an index (Priority: P1)

The tables above are read in full millions of times. Adding the missing indexes speeds up most API pages and the sync worker at once, without code changes. Removing duplicate indexes makes ranking and player writes cheaper.

**Why this priority**: highest gain for the lowest risk; one migration.

**Independent Test**: run the migration on the copy; the filters listed in the table above use an index scan; the duplicate indexes are gone; nothing else changes.

**Acceptance Scenarios**:

1. **Given** the copy without the new indexes, **When** a lookup by `Entries.teamId`, `Standings.entryId`, `Players.sub`, `Notifications.sendToId`, `EncounterCompetitions.drawId` (and the others in the table) runs, **Then** the plan shows a sequential scan and the before time is recorded.
2. **Given** the migration has run, **When** the same lookups run, **Then** each uses an index. A lookup that returns a few rows reads at least 90% fewer pages. A lookup that returns many rows (a club's members, a month of games or ranking points) reads little more than the pages that hold those rows.
3. **Given** production, **When** the migration runs, **Then** every index is created with `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, so no table is locked, and dropped indexes use `DROP INDEX CONCURRENTLY IF EXISTS`.

---

### User Story 2 - The API reuses database connections (Priority: P1)

Today the API opens a new connection for many requests (73 ms each) and never uses more than five at once.

**Why this priority**: one configuration change that removes a fixed cost from many requests and stops requests from queueing behind each other.

**Independent Test**: with the pool configured, a burst of requests against the local API opens a handful of connections instead of one per request, and the total number of connections over all services stays within the server limit.

**Acceptance Scenarios**:

1. **Given** the pool settings come from configuration with defaults, **When** the API starts, **Then** Sequelize uses them (`max`, `min`, `idle`, `acquire`).
2. **Given** 20 parallel requests after 30 seconds of quiet, **When** they finish, **Then** fewer new connections are opened than today and no request waits for a connection longer than today.

---

### User Story 3 - Slow API queries are rewritten (Priority: P1)

These queries are slow because of how they are written, not because an index is missing:

- **Dashboard** (`playerEncounterCompetitions`): rewritten to a CTE with UNION branches in PR #1052 (BAD-356), which passed the same-answers check and is merged into `develop` and `feat/refactor` as the base. S2 then replaces its query with a version that collects the player's own encounters first and checks "8 completed games" only for those, and reviews the indexes it added. Research C1: 911/302 ms → 3.6/0.3 ms with the `EncounterCompetitions` team-and-date indexes of User Story 1 (A5) on top of the base (#1052 and its indexes); 17/13 ms with A5 alone; 48/38 ms with neither.
- **Enrollment ranking lookup** (`GetClubTeams`, enrollment, line-up check): the newest ranking place per player at a date. `DISTINCT ON` (production) and `ROW_NUMBER()` (S3, `findLatestRankingPlaces`) both read a player's whole ranking history. A lookup that takes one row per player from the `(systemId, playerId, rankingDate DESC)` index reads only what it returns.
- **`encounterCompetitions`**: always joins games and players, even when the filter does not need them.
- **`averageLevel`** (sub-event average level): thousands of queries per sub-event on a cache miss; one aggregate query can do the same.
- **Player search**: `ILIKE '%text%'` on first name, last name and member id reads the whole `Players` table for every search, twice (count and rows). The frontend already debounces the input (600 ms, minimum length), so this is about the cost per search, not the number of searches. **Conditional**: trigram indexes (`pg_trgm`) make a search almost free (research C5), but the gain is small in total and part of today's p95 is connection setup and queueing. Decide after the connection pool (US2) is in production: only if Sentry still shows a search p95 well above 200 ms.

**Why this priority**: the dashboard and `GetClubTeams` are the two slowest operations in production.

**Independent Test**: for each rewrite, the same-answers check on the copy passes and the before/after shows the gain.

**Acceptance Scenarios**:

1. **Given** a sample of real players or clubs, **When** the old and the new query run on the copy, **Then** they return the same rows.
2. **Given** the enrollment ranking lookup for a club's players at the enrollment reference date (10 June today; Badminton Vlaanderen confirmed 7 May, which BAD-401 will apply), **When** it runs, **Then** it reads at most a few pages per player instead of the player's full history.

---

### User Story 4 - Lists stop running one query per row (Priority: P2)

Encounter lists (calendars, event pages) fetch each encounter's location, games, game players, ranking points and change requests one by one. Club and team player lists fetch each player's ranking separately on the 4.8M-row ranking table.

**Why this priority**: `Encounters` alone is 21.6k requests a month at 440 ms; the pattern repeats on several pages.

**Independent Test**: run the GraphQL operation on the local API before and after; count the queries per request.

**Acceptance Scenarios**:

1. **Given** an `Encounters` request for a month of a club's encounters, **When** it runs, **Then** the number of queries does not grow with the number of encounters.
2. **Given** a club player list with rankings, **When** it runs, **Then** rankings are fetched in one query for all players.

---

### User Story 5 - The sync worker does less repeated work (Priority: P3)

Every event sync starts all its queries at once (the `runParallel` helper limits nothing because it receives promises that already run), regenerates games and game players for every encounter, and recalculates points for every game of the event, row by row. It also holds one transaction for the whole event, including HTTP calls to Visual.

**Why this priority**: it loads the server and holds locks during score entry, but users do not wait on it directly. One exception: the game generation that D2 fixes also runs when a line-up is saved, so that fix speeds up an API request too.

**Independent Test**: count the queries of one event sync before and after, with the Visual calls replaced by recorded responses.

**Acceptance Scenarios**:

1. **Given** an event whose games did not change, **When** it syncs, **Then** no game players or points are rewritten.
2. **Given** `runParallel(tasks, n)`, **When** it runs, **Then** at most `n` tasks run at the same time.

---

### User Story 6 - The ranking worker writes in bulk (Priority: P3)

After every ranking place insert, a model hook updates `RankingLastPlaces` with two to three queries per player. The places calculation fetches each player's games three to six times.

**Why this priority**: affects ranking sync and recalculation runs, not page loads.

**Independent Test**: count the queries for one publication sync and one places run on a fixed set of players, before and after.

**Acceptance Scenarios**:

1. **Given** a publication with N players, **When** it is stored, **Then** last places are updated with a fixed number of queries per chunk, not per player.

---

### Edge Cases

- An index that production already has under another name: the migration checks the production index list (snapshot of 2026-11-25) and does not add a duplicate.
- An interrupted `CREATE INDEX CONCURRENTLY` leaves an invalid index; `_shared-migrate.yml` already checks for invalid indexes before migrating.
- A query that is faster on the copy but chooses a different plan in production: the after measurement in production (Sentry) is part of done.
- No team membership in production has an end date; queries that filter on membership periods behave as "started before the date". Rewrites keep the condition so the answer does not change once end dates are filled.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: Every fix MUST come with a before and after measurement taken with the [measurement method](#measurement-method).
- **FR-002**: A rewritten query MUST return the same rows as the old one on the copy, except for a named, documented bug fix.
- **FR-003**: Indexes MUST be added and removed `CONCURRENTLY` with `IF [NOT] EXISTS`. These migrations do not wrap their work in a transaction (unlike the usual migration pattern), and they send one statement per `query()` call: `CONCURRENTLY` fails inside a transaction block, and a string with several statements runs as one transaction.
- **FR-004**: Before a migration adds an index, it MUST be checked against the production index list, so no duplicate is created.
- **FR-005**: Connection pool settings MUST come from configuration, with defaults that keep the sum over all services below the server's `max_connections`.
- **FR-006**: Query rewrites MUST keep working on SQLite, which the unit tests use, or fall back to a portable form there.
- **FR-007**: Fixes MUST NOT change behaviour that users see, other than speed.
- **FR-008**: Tests come first: each rewrite gets a unit test that pins the new query shape and the old behaviour.

### Key Entities

- **Candidate**: one slow query or pattern; has a location in the code, a cause, a proposed fix, a before and an after measurement, and a ticket.
- **Measurement**: a timing and pages read for one query or request, on the copy or in production, with its parameters and date.

## Success Criteria *(mandatory)*

### Measurable Outcomes

These targets are proposals, to confirm once the before measurements are in.

- **SC-001**: `PlayerEncounterCompetitions` p95 in production below 500 ms (now 4.4 s).
- **SC-002**: `GetClubTeams` p95 in production below 500 ms (now 3.4 s).
- **SC-003**: `Encounters` p95 in production below 300 ms (now 990 ms).
- **SC-004**: The rows read by sequential scans on the eight tables above drop by at least 90%, comparing two statistics snapshots of equal length before and after the deploy.
- **SC-005**: New database connections per API request drop by at least 80% (Sentry `pg.connect` per request).
- **SC-006**: Every fix in the report has a before and after number.

## Out of scope

Found during the audit, but bugs rather than speed. They get their own tickets:

- `encounterCompetitions` counts joined rows instead of encounters, so the total it reports is too high.
- `Player.getCurrentRanking` returns the oldest ranking place instead of the newest when a player has no last place.
- The Twizzit sync runs `UPDATE "Players" SET competitionPlayer = false` without quotes, which refers to a column that does not exist, so the statement fails.

Also out of scope: server sizing, and creating the `pg_stat_statements` extension in production (a change on the production server, to decide outside this project).

## Assumptions

- The local copy behaves like production for plan choice once the planner settings match; the after measurement in production confirms it.
- Table sizes grow slowly; the gains hold for the next seasons.
- S2 work goes through `feat/refactor`. PR #1052 was merged into `develop` and reached `feat/refactor` through the usual `develop` → `feat/refactor` PR (#1183); S2 measures its gains against #1052 as the base.
