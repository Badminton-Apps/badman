# Implementation Plan: Fix Slow Queries and Missing Indexes on Critical Paths

**Branch**: `docs/bad-411-s2-slow-queries-spec` (plan); implementation per ticket off `feat/refactor` | **Date**: 2026-11-25 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `/specs/040-s2-slow-queries/spec.md`
**Tickets**: parent BAD-360; BAD-411 (measurement, this spec), BAD-412 (US1 indexes), BAD-413 (US2 pool), BAD-414 (US3 rewrites), BAD-415 (US4 N+1), BAD-416 (US5 sync worker), BAD-417 (US6 ranking workers), BAD-418 (report); BAD-356 (PR #1052, the base for C1)

## Summary

Production measurements (Sentry, statistics views) and a code audit give a ranked list of slow queries ([research.md](research.md)). The fixes are grouped by type, one ticket per group:

1. **Indexes** (US1, group A): one migration adds the missing indexes and drops the duplicates, all `CONCURRENTLY`.
2. **Connection pool** (US2, P1): pool settings from configuration.
3. **Query rewrites** (US3, group C): the dashboard query (C1, on top of PR #1052 as the base), the enrollment ranking lookup, `encounterCompetitions`, `averageLevel`. Player search (C5) only if it is still slow after the pool change.
4. **N+1 in the API** (US4, group B): request-scoped DataLoaders for encounter and player fields.
5. **Sync worker** (US5, group D) and **ranking workers** (US6, group E).
6. **Report**: before and after for every fix, on the copy and in production.

Order: indexes and pool first (largest gain, smallest change), then the rewrites of the two slowest operations, then N+1, then the workers.

## Technical Context

**Language/Version**: TypeScript 5.8, Node 22
**Primary Dependencies**: NestJS 11, Sequelize 6 (sequelize-typescript), `dataloader` 2 (already used in `@badman/backend-graphql`)
**Storage**: PostgreSQL 16 (production, dev, local copy); SQLite in-memory for some unit specs
**Testing**: Jest via `turbo run test`; SQL-shape tests for rewrites; same-answers checks on the local copy (not part of CI, scripts in [measurements/](measurements/))
**Target Platform**: Render (Linux, Node), API and Bull workers
**Project Type**: Backend monorepo (Turborepo + pnpm), internal packages
**Performance Goals**: spec SC-001 to SC-006
**Constraints**: GraphQL schema unchanged; same answers as today except named bug fixes; indexes without table locks; total connections below `max_connections` (100)
**Scale/Scope**: 16 indexes, one pool setting, 4 query rewrites, 5 N+1 areas, 10 worker items

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Applies? | Status |
| --- | --- | --- |
| I. Code-first GraphQL via Sequelize models | Model `@Index` decorators are updated to match the migrations, so `sync()` in tests builds the same indexes | ✅ Pass |
| II. Translation discipline | No i18n changes | ✅ Pass |
| III. Transactional mutations | No mutation changes its transaction shape. The sync worker's per-event transaction is split (D6), which is worker code, not a mutation | ✅ Pass |
| IV. Resolver test discipline | Rewrites get co-located specs with mocked statics and SQL-shape assertions; DataLoaders get unit tests | ✅ Pass |
| V. Frontend in a separate repository | No frontend code | ✅ Pass |
| Stack constraints | No new libraries. The conditional C5 would add the `pg_trgm` extension (PostgreSQL contrib) | ✅ Pass (C5 decided separately) |
| Workflow | Branches off `feat/refactor` per team decision; PR #1052 went through `develop` and is merged into `feat/refactor` | ✅ Pass (documented exception) |

## Project Structure

### Documentation (this feature)

```text
specs/040-s2-slow-queries/
├── spec.md
├── plan.md
├── research.md        # candidates and before/after measurements
├── measurements/      # SQL used for the measurements (no personal data)
└── tasks.md
```

### Source Code (repository root)

```text
database/migrations/                                  # A: index migration
packages/backend-database/src/models/                 # A: @Index decorators; E1: RankingPlace hook
packages/backend-database/src/provider/config.ts      # P1: pool settings
packages/backend-database/src/queries/latest-ranking-places.ts   # C2 (added by S3)
packages/backend-graphql/src/resolvers/               # C3, C4, C5, B1–B5
packages/backend-ranking/src/services/system/         # B5: RankingSystemService
packages/backend-graphql/src/loaders/                 # B: DataLoaders
packages/backend-authorization/src/decorators/        # A1 (index only, no code change)
packages/utils/src/lib/run-parallel.ts                # D1
apps/worker/sync/src/app/processors/                  # D3–D6
packages/backend-competition/encounter-games/         # D2 (shared with the API)
packages/backend-ranking/, packages/backend-belgium/  # E2–E4
```

## Dependencies between tickets

- **C2** changes `findLatestRankingPlaces`, which came with the S3 stack (PR #1180, merged into `feat/refactor` on 2026-11-26).
- **C1** builds on PR #1052, which is merged into `feat/refactor` (via #1183). Its measured gain needs the A5 indexes, so it comes after the index migration. The rewrite may drop `games_completed_competition_idx`, which it no longer needs.
- **A** goes first: C1 and several B and D items need an index from A to pay off.
- **P1** is independent.

## Connection pool sizing (P1)

Each service runs one instance on Render. During a deploy the old and the new instance overlap for a moment, so the pools must fit twice. Budget: `max_connections = 100`, minus 3 reserved for superusers and about 15 for migrations, admin tools and headroom.

| Service | `max` | `min` | `idle` | Render environment |
| --- | --- | --- | --- | --- |
| API | 15 | 2 | 60 s | `DB_POOL_MAX=15`, `DB_POOL_MIN=2` |
| Sync worker | 10 | 0 | 60 s | `DB_POOL_MAX=10` |
| Ranking worker | 5 | 0 | 60 s | none (defaults) |
| Places worker | 5 | 0 | 60 s | none (defaults) |
| Points worker | 5 | 0 | 60 s | none (defaults) |
| **Total** | **40** (80 during a deploy overlap) | | | |

The defaults in code are max 5, min 0, idle 60 s and acquire 60 s (`DB_POOL_MAX`, `DB_POOL_MIN`, `DB_POOL_IDLE_MS`, `DB_POOL_ACQUIRE_MS`). A service without settings keeps Sequelize's maximum of 5, so it cannot exhaust the server.

That leaves about 2 connections to spare during an overlap (100 − 3 − 15 = 82). The margin is small on purpose: the pools rarely fill up, and an overlap lasts seconds. A second instance of any service, or a new worker, needs this table recalculated first.

## Open questions

- Only if C5 goes ahead: may the migration user create the `pg_trgm` extension? Earlier migrations created `postgis` and `pgcrypto`, and `pg_trgm` is a trusted extension (any user with `CREATE` on the database may create it), so this is likely; confirm on staging first.
