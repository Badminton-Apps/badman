# Tasks: Fix Slow Queries and Missing Indexes on Critical Paths

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md)
**Tests**: tests come first for every code change (house rule). Same-answers checks and before/after measurements run on the local copy of production with the scripts in [measurements/](measurements/).

Each phase is one ticket. Phases 3 to 8 are independent of each other unless noted.

## Phase 1: Measurement and candidate list

- [x] T001 Collect production statistics (tables, indexes, settings) and Sentry traces; record them in spec.md
- [x] T002 Code audit of the API and the workers; candidate list in research.md
- [x] T003 Restore the production copy locally with production's planner settings; measurement scripts in specs/040-s2-slow-queries/measurements/
- [x] T004 Same-answers check and speed of PR #1052 (C1) in research.md
- [x] T005 Before and after for group A, C2 and P1 in research.md
- [x] T006 Before measurements for B1 and B2 (B3–B5 are measured with their fix) (queries per GraphQL request on the local API against the copy) in research.md

## Phase 2: Base

- [x] T007 Merge PR #1052 into `develop`, then `develop` into `feat/refactor` through a PR (#1183)

## Phase 3: Indexes (US1, group A)

- [x] T008 [US1] Check every index in research.md group A against the production index list (snapshot 2026-11-25) and against PR #1052's indexes
- [x] T009 [US1] Migration database/migrations/<date>-add_s2_missing_indexes.js: the indexes of measurements/group-a-indexes.sql with `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, and a `down` that drops them `CONCURRENTLY`. No transaction around the work, and one statement per `queryInterface.sequelize.query()` call (FR-003)
- [x] T010 [US1] Check `Players.sub` for duplicates on the copy; make the index unique only if there are none (there are 5, so it is not unique)
- [x] T011 [US1] Migration that drops `players_id`, `players_slug` and `lastPlaces_ranking_index` (A10) with `DROP INDEX CONCURRENTLY IF EXISTS`, same rules as T009. Keep `lastPlaces_unique_constraint`. Also drop `RankingPlaces.ranking_index` (research A10)
- [x] T012 [US1] Update the model index declarations (`@Index`, `@Table({ indexes })`) in packages/backend-database/src/models/ for the indexes S2 adds or drops, so `sync()` in tests matches production for those: add the new ones and remove the decorators of dropped indexes (`lastPlaces_ranking_index`, `ranking_index`)
- [x] T013 [US1] Run the migrations on the copy; rerun measurements/group-a.sql; fill the after column

## Phase 4: Connection pool (US2, P1)

- [x] T014 [US2] Test: packages/backend-database/src/provider/config.spec.ts asserts the pool options come from config with defaults
- [x] T015 [US2] Read `DB_POOL_MAX`, `DB_POOL_MIN`, `DB_POOL_IDLE_MS`, `DB_POOL_ACQUIRE_MS` in packages/backend-database/src/provider/config.ts and the config schema in packages/utils; document them in .env.example
- [ ] T016 [US2] Set the values from plan.md "Connection pool sizing" per service in the Render dashboard
- [x] T017 [US2] Rerun measurements/pool.js with the chosen values; fill research.md (P1 was measured with these values)

## Phase 5: Query rewrites (US3, group C)

- [x] T018 [US3] C1: SQL-shape test, then rewrite `playerEncounterCompetitions` in packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts to collect the player's encounters first and check "8 completed games" per candidate (research C1); same-answers check on the copy; decide whether to drop `games_completed_competition_idx` (dropped: nothing uses it)
- [x] T019 [US3] C2: test, then make `findLatestRankingPlaces` in packages/backend-database/src/queries/latest-ranking-places.ts use one top-1 lookup per player (`LATERAL` on Postgres, `ROW_NUMBER()` kept on SQLite for the unit specs); same-answers check on the copy
- [x] T020 [US3] C3: tests, then join games and players in `encounterCompetitions` only when the filter needs them; measure
- [x] T020a [US3] C3, second part: the player calendar's `"$games.players.id$"` filter as `id IN (subquery)`, so that path also drops the join (and BAD-419's wrong count).
- [x] T021 [US3] C4: test, then replace the nested lookups in `averageLevel` (packages/backend-graphql/src/resolvers/event/competition/subevent.resolver.ts) with one aggregate query; same-answers check
- [ ] T022 [US3] C5 (conditional, after Phase 4 is in production): check the `SearchPlayer` and `Search` p95 in Sentry. Only if it is still well above 200 ms: confirm on staging that the migration user may create `pg_trgm`, add the extension and trigram indexes, measure

## Phase 6: One query per row in the API (US4, group B)

- [x] T023 [US4] B1: DataLoaders for location, games, game players, ranking points, latest encounter change and assemblies; tests in packages/backend-graphql/src/loaders/
- [x] T024 [US4] B2: batch the line-up players of entries (`GetClubTeams`) and the players' teams in club lists (`GetClubPlayers`)
- [x] T024a [US4] B2, rest: fix the default order of `rankingPlaces` (`take: 1` returned an arbitrary place); the players tab stops asking for the field in the frontend instead of batching it (see research). `PlayerTeamResolver`'s ranking fields already pass their order correctly; they still run one query per player, but only for the players of one team, so batching them is not needed
- [x] T025 [US4] B3, B4: batch `getCurrentRanking` callers (no change needed, see research) and `PlayerGames`; B5: route the API's ranking system read queries through `RankingSystemService` (done; the package-level lookups stay, see research)
- [ ] T026 [US4] Queries per request before and after on the local API; fill research.md

## Phase 7: Sync worker (US5, group D)

- [x] T027 [US5] D1: test, then make `runParallel` in packages/utils/src/lib/run-parallel.ts take functions and limit concurrency; update callers
- [x] T028 [US5] D2–D5: rewrite only changed game-player slots with one ranking lookup and `bulkCreate`, skip unchanged games and points, check the winner first, recompute encounter scores once. D2 also changes `createAssembly` and `generateEncounterGames`; test those too
- [x] T029 [US5] D6: fetch from Visual before opening the transaction; keep one transaction per event (decided 2026-12-03)
- [x] T030 [US5] Count queries for one event sync before and after with the harness (Visual responses generated from the copy; baseline in research.md); fill the After column

## Phase 8: Ranking workers (US6, group E)

- [x] T031 [US6] E1: test, then replace the per-row last-place hook with one upsert per chunk
- [x] T032 [US6] E2–E4: fetch games once per player, store a game's points with one upsert (replaces "skip the lookup after the points window is cleared", see research.md E3), map players by member id
- [x] T033 [US6] Count queries for one publication sync, one places run and one points run before and after; fill research.md

## Phase 9: Report

- [ ] T034 After deploy: Sentry averages and p95 per operation (including `SearchPlayer` and `Search`, which decide T022), and a second statistics snapshot compared with 2026-11-25; fill "Production after deploy" in research.md
- [ ] T035 Delete the production copy, the dump and the exported statistics from the developer machine

## Dependencies

- Phase 3 before T018: the C1 variant's gain needs the A5 indexes.
- Phase 3 before T026 and T030: several per-row lookups only pay off with the indexes.
- Phase 9 after the fixes reach production.
