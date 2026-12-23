# Technical debt registry

<!--
Versions (newest first):
- v1.24 — 2026-12-23 — Add "Team: `membershipType` (regular/backup) still stored and in the API" (BAD-497).
- v1.23 — 2026-12-22 — Remove "Authorization: transition to declared policies": unclassified errors reach a deployed API's clients with a generic message (BAD-477).
- v1.22 — 2026-12-22 — Add "Authorization: some reads stay open until the frontend handles a refusal" (BAD-486).
- v1.21 — 2026-12-22 — Add "Rate limit and query cost: counts per API process, root lists without a page size" (BAD-487).
- v1.20 — 2026-12-22 — "Authorization: transition to declared policies": the allow-list and inline checks are gone (BAD-474); only the error messages remain (BAD-477).
- v1.19 — 2026-12-22 — Add "Line-up rules: blocking check and save are not one transaction" (BAD-452).
- v1.18 — 2026-12-21 — Add "Line-up visibility: lists are filtered after paging" (BAD-485).
- v1.17 — 2026-12-21 — Add "GraphQL: older update inputs still use OmitType"
  from S4 slice 3 (BAD-469).
- v1.16 — 2026-12-21 — Add "Authorization: transition to declared policies"
  from S4 slice 1 (BAD-467).
- v1.15 — 2026-12-21 — Add "Event: per-competition moving deadlines no longer
  read" (BAD-423).
- v1.14 — 2026-12-09 — Add "Club membership checks warn instead of block"
  (BAD-398, BAD-460).
- v1.13 — 2026-12-08 — "Event: `usedRankingUnit` / `usedRankingAmount`": the
  fields are gone from the model and the API; only the columns remain (BAD-449, BAD-450).
- v1.12 — 2026-12-07 — Add "Event: `usedRankingUnit` / `usedRankingAmount`
  no longer read" (BAD-407).
- v1.11 — 2026-12-07 — "Season module: database instants assume
  midnight-in-Brussels storage": the membership check moves to midday on
  1 July, so midnight-UTC memberships count (BAD-400).
- v1.10 — 2026-12-07 — "Season module: database instants assume
  midnight-in-Brussels storage": the Twizzit window is now
  `encounterSeasonWindow` (BAD-397).
- v1.9 — 2026-12-04 — Add "Database: indexes of the 2026 index migrations not
  declared on the models" from S2 (BAD-412).
- v1.8 — 2026-11-30 — Add "Ranking lookup: Postgres SQL only runs in opt-in
  integration specs" from spec 040 (S2, BAD-414).
- v1.7 — 2026-11-25 — Add "Season module: database instants assume
  midnight-in-Brussels storage" from spec 039 (S3 groundwork).
- v1.6 — 2026-11-13 — Remove the duplicated "Enrollment validation:
  cross-request caching deferred" entry.
- v1.5 — 2026-06-10 — Resolve "Legacy Angular frontend" (deleted in feature
  036, the Nx→Turborepo cutover). Add "Turborepo migration deferrals" entry.
  Update all moved paths (libs/* → packages/*).
- v1.4 — 2026-05-21 — Add "Enrollment validation: cross-request caching deferred" from feat-028.
- v1.3 — 2026-05-05 — Remove "Team: teamNumber auto-increment race on createTeam"
  (spec 008, BAD-152). The race still exists for the placeholder number assigned
  by createTeam, but a duplicate placeholder is no longer a numbering risk because
  recalculateTeamNumbersForGroup overwrites all placeholder numbers with
  rank-correct values the first time the wizard calls it. The entry is no longer
  tracking a user-visible hazard.
- v1.2 — 2026-04-30 — Add three team-resolver entries from
  002-team-resolver-improvements: no DB uniqueness on `Teams(link, season)`
  (narrow concurrent-write window), pre-existing `teamNumber`
  auto-increment race intentionally out of scope, FE migration of
  `createTeam` callers tracked in Linear BAD-128.
- v1.1 — 2026-04-29 — Add three BAD-21 backend entries: no DB-level
  uniqueness on Entries (narrow concurrent-write window), silent
  cross-sub-event move on createEnrollment, deferred capacity-error codes
  (SUB_EVENT_FULL etc.).
- v1.0 — 2026-04-27 — Initial registry: three seed entries (Visual API
  date duality, XmlScores/XmlStats z.unknown(), legacy Angular frontend).
-->

## How to use

- **Add** an entry the same commit you ship a _knowing_ compromise. Don't add things you'd routinely fix in a small refactor.
- **Remove** an entry in the same commit that resolves the debt. Stale entries are worse than missing ones.
- **Required fields** per entry: where, what, why we shipped it, fix effort + trigger to revisit. Skip the rest.
- **Add a row** to the table below for every entry, in the same order. Sort within each Area by impact (worst first).
- **Bump the version** at the top when you add, remove, or materially edit an entry.

## Debt table

| Title                                                                                                                            | Area     | Where                                                                                                                                          | Effort                           | Trigger to revisit                                                                                                           | Status |
| -------------------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------ |
| [Visual API: schema/interface duality on Date fields](#visual-api-schemainterface-duality-on-date-fields)                        | Backend  | `packages/backend-visual/src/utils/visual-result.ts`                                                                                           | ~1 day                           | New Visual date field, or sync regression from a date-format change                                                          | open   |
| [Visual API: XmlScores / XmlStats kept as z.unknown()](#visual-api-xmlscores--xmlstats-kept-as-zunknown)                         | Backend  | `packages/backend-visual/src/utils/visual-result.ts`                                                                                           | ~half day                        | First feature that actually reads `.Scores.Score` / `.Stats.Stat`                                                            | open   |
| [Enrollment: no DB-level uniqueness on `Entries`](#enrollment-no-db-level-uniqueness-on-entries)                                 | Backend  | `packages/backend-database/src/models/event/entry.model.ts`, `packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts` | ~half day                        | First observed duplicate-entry incident in prod, OR a contention bug report on the enrollment-submit flow                    | open   |
| [Enrollment: silent cross-sub-event move on createEnrollment](#enrollment-silent-cross-sub-event-move-on-createenrollment)       | Backend  | `packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts`                                                              | ~half day (BE) + FE coordination | Product asks why teams "disappear" from one sub-event after re-enrolling into another                                        | open   |
| [Enrollment: capacity-style error codes deferred from BAD-21 v1](#enrollment-capacity-style-error-codes-deferred-from-bad-21-v1) | Backend  | `packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts`                                                              | ~quarter day per code            | First product/UX request for "sub-event full" feedback, or first time a sub-event hits a published cap                       | open   |
| [Team: no DB uniqueness on `Teams(link, season)`](#team-no-db-uniqueness-on-teamslink-season)                                    | Backend  | `packages/backend-database/src/models/team.model.ts`, `packages/backend-graphql/src/resolvers/team/team.resolver.ts`                           | ~half day                        | First observed duplicate `(link, season)` team in prod, OR a contention bug report on the team-create / season-rollover flow | open   |
| [Team: FE migration of `createTeam` callers (BAD-128)](#team-fe-migration-of-createteam-callers-bad-128)                         | Frontend | active frontend repo (separate); pointer only here                                                                                             | tracked in Linear                | BAD-128 closes                                                                                                               | open   |
| [Enrollment validation: cross-request caching deferred](#enrollment-validation-cross-request-caching-deferred)                   | Backend  | `packages/backend-competition/enrollment/src/services/cache/enrollment-validation-cache.service.ts`                                            | ~1–2 days                        | First complaint that repeated `enrollmentValidation(validate: true)` calls are slow across separate GraphQL requests         | open   |
| [Season module: database instants assume midnight-in-Brussels storage](#season-module-database-instants-assume-midnight-in-brussels-storage) | Backend | `packages/utils/src/lib/season/calendar.ts`, `packages/utils/src/lib/season/season.ts` | M | a service runs without `TZ=Europe/Brussels`, or a feature needs exact membership dates for 2022–2023 data | open |
| [Database: indexes of the 2026 index migrations not declared on the models](#database-indexes-of-the-2026-index-migrations-not-declared-on-the-models) | Backend | `database/migrations/20260521000000-add_ranking_place_lookup_index.js`, `database/migrations/20260612000000-add_player_encounter_lookup_indexes.js` | ~1 hour | a test depends on one of these indexes, or the next change to these models | open |
| [Event: `usedRankingUnit` / `usedRankingAmount` columns still in the database](#event-usedrankingunit--usedrankingamount-columns-still-in-the-database) | Backend | `event."EventCompetitions"`, `event."EventTournaments"` | ~1 hour (BAD-450) | the release after BAD-449 is in production | open |
| [Event: per-competition moving deadlines no longer read](#event-per-competition-moving-deadlines-no-longer-read) | Backend | `EventCompetition.changeOpenDate`, `changeCloseDatePeriod1/2`, `changeCloseRequestDatePeriod1/2` | ~1 hour | the frontend no longer reads the fields | open |
| [GraphQL: older update inputs still use OmitType](#graphql-older-update-inputs-still-use-omittype) | Backend | `packages/backend-database/src/models/**/*.model.ts` | ~1 hour per input | the next change to such an input or its update mutation | open |
| [Line-up visibility: lists are filtered after paging](#line-up-visibility-lists-are-filtered-after-paging) | Backend | `packages/backend-graphql/src/resolvers/player/player.resolver.ts`, `packages/backend-graphql/src/resolvers/game/game.resolver.ts` | ~1 day | A client pages through `Player.games` or `games` and relies on full pages | open |
| [Rate limit and query cost: counts per API process, root lists without a page size](#rate-limit-and-query-cost-counts-per-api-process-root-lists-without-a-page-size) | Backend | `apps/api/src/rate-limit.ts`, `packages/backend-graphql/src/query-limits/query-limits.ts`, `packages/backend-graphql/src/utils/list.args.ts` | ~half day each | the API runs on more than one instance, or a query without `take` shows up in slow-request traces | open |
| [Team: `membershipType` (regular/backup) still stored and in the API](#team-membershiptype-regularbackup-still-stored-and-in-the-api) | Backend | `public."TeamPlayerMemberships".membershipType`, `TeamPlayerMembership.membershipType`, `PlayerTeamInput.membershipType`, `updateTeamPlayerMembership` | ~1 hour | the frontend no longer reads or sends `membershipType` | open |
| [Turborepo migration deferrals (feature 036)](#turborepo-migration-deferrals-feature-036)                                        | Backend  | `turbo.json`, root `package.json`, `eslint.config.js`                                                                                          | 3 small PRs                      | CI slowness (remote cache), nestjs-i18n upgrade need, or lint-tightening push                                                | open   |

---

## Backend

### Visual API: schema/interface duality on Date fields

- **Where**: [packages/backend-visual/src/utils/visual-result.ts](../packages/backend-visual/src/utils/visual-result.ts) — `XmlTournament`, `XmlMatch`, `XmlTeamMatch`, `XmlItem` interfaces vs their `*Schema` zod schemas.
- **What**: ~16 date fields (`StartDate`, `EndDate`, `MatchTime`, `LastUpdated`, the various `*PublicationDate` fields) are typed as `Date` in the consumer-facing interfaces but as `string` in the runtime schemas.
- **Why we shipped it**: collapsing to one source of truth means either (a) transforming strings → Date in the schema, or (b) updating ~20 consumer call sites in worker-sync that assign these fields to Sequelize `Date` columns. Out of scope for the validation rollout. Not actively buggy — the one case that _was_ (broken `PublicationDate`) is fixed.
- **Fix**: path A. Add a shared `xmlDate` helper:
  ```ts
  const xmlDate = z
    .union([z.string(), z.date()])
    .transform((v): Date | null => {
      if (v instanceof Date) return isValid(v) ? v : null;
      const parsed = parseISO(v);
      return isValid(parsed) ? parsed : null;
    })
    .nullable()
    .optional();
  ```
  Replace `z.string().optional()` with `xmlDate` on the date fields. Drop the legacy interfaces; let `z.infer` give consumers `Date | null`. Update [event.processor.ts](../apps/worker/sync/src/app/processors/sync-events-v2/tournament/processors/event.processor.ts) for the `null` case. Rewrite affected tests in [visual.service.spec.ts](../packages/backend-visual/src/services/__tests__/visual.service.spec.ts) to expect `Date` instances.
- **Status**: open. **Owner**: unowned.

### Visual API: XmlScores / XmlStats kept as z.unknown()

- **Where**: [packages/backend-visual/src/utils/visual-result.ts](../packages/backend-visual/src/utils/visual-result.ts) — `XmlScoresSchema.Score`, `XmlStatsSchema.Stat`.
- **What**: inner field is `z.unknown()`; the legacy `XmlScores` / `XmlStats` interfaces still live alongside the schemas. Every other wrapper (`XmlPlayers`, `XmlStructure`, `XmlSets`) was unified in `58bfc2456`.
- **Why we shipped it**: `arrayOf(XmlScoreSchema)` / `arrayOf(XmlStatSchema)` re-trip TS7056 ("inferred type exceeds maximum length") because the recursion `XmlMatch → XmlSets → XmlSet → XmlScores` is too deep. Nothing reads `.Score` or `.Stat` today (`ScoreStatus` is a separate top-level field), so there's no consumer pain.
- **Fix**: either explicit `z.ZodType<XmlScores>` annotations to break inference depth, or replace `XmlScoresSchema` / `XmlStatsSchema` references in `XmlSetSchema` with `z.unknown()` so the deepest layer doesn't reference them.
- **Status**: open. **Owner**: unowned.

### Enrollment: no DB-level uniqueness on `Entries`

- **Where**: [packages/backend-database/src/models/event/entry.model.ts](../packages/backend-database/src/models/event/entry.model.ts) (no `@Unique`), [packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts](../packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts) (idempotency short-circuit).
- **What**: A team's enrollment is meant to be unique per `(teamId, subEventId)` (and even per `teamId` alone, given `Team @HasOne EventEntry`), but no DB-level `UNIQUE` constraint backs this. Idempotency for the BAD-21 fix is enforced _only_ at the application layer via the `team.entry?.subEventId === subEventId` short-circuit inside a Sequelize transaction at the API's default isolation level. Two truly simultaneous submits could both pass the read-back check before either commits and produce two `EventEntry` rows for one team.
- **Why we shipped it**: BAD-21 was scoped as a bug-fix. Adding `UNIQUE(teamId)` on `event.Entries` requires a migration plus a one-time dedupe of any existing duplicates (we don't know yet whether prod has any), plus catching `SequelizeUniqueConstraintError` and translating it into the idempotent-success path. Out of scope for the bug fix; observed concurrency profile (single user clicking submit) does not warrant the change today.
- **Fix**: add a migration introducing `UNIQUE(teamId)` on `event.Entries` (or `UNIQUE(teamId, subEventId)` if product later wants multi-entry-per-team). Pre-run a dedupe SELECT to surface any colliding rows; resolve manually before applying. Update the resolver's catch path to translate `SequelizeUniqueConstraintError` into the `alreadyExisted: true` success path (matching the in-memory short-circuit). Add an integration test that fires two concurrent `createEnrollment` calls and asserts exactly one row.
- **Status**: open. **Owner**: unowned.

### Enrollment: silent cross-sub-event move on createEnrollment

- **Where**: [packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts](../packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts) — the fall-through path after the idempotency short-circuit.
- **What**: When a team already has an `EventEntry` pointing to a _different_ `subEventId` than the one being submitted, the resolver silently re-attaches that entry to the new sub-event via `subEvent.addEventEntry(entry)`, and the response `alreadyExisted: false` does not distinguish "newly created" from "moved from elsewhere". This was the pre-BAD-21 behavior; BAD-21 preserved it intentionally to keep scope small.
- **Why we shipped it**: BAD-21's clarification round (Q3) explicitly closed the v1 error-code list to five values and decided to model `ALREADY_ENROLLED` as success; introducing a sixth code (`ALREADY_ENROLLED_ELSEWHERE`) here would have contradicted that decision. The cross-sub-event move semantics are also entangled with how the FE composes the enrollment UI, which this fix does not touch.
- **Fix**: decide with product whether a move should (a) stay silent, (b) require explicit `force: true` from the FE, or (c) surface as a new `ALREADY_ENROLLED_ELSEWHERE` code. Then either widen `EnrollmentResult` (e.g. `previousSubEventCompetitionId: ID | null`) or add the new code to the closed list and to the FE's translation map. Coordinate with the active frontend repo.
- **Status**: open. **Owner**: unowned.

### Enrollment: capacity-style error codes deferred from BAD-21 v1

- **Where**: [packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts](../packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts) — the closed v1 error-code list (`PERMISSION_DENIED`, `TEAM_NOT_FOUND`, `SUB_EVENT_NOT_FOUND`, `SEASON_MISMATCH`, `INTERNAL_ERROR`).
- **What**: Capacity / state-of-sub-event failure modes mentioned in the BAD-21 backend-context comment — most notably `SUB_EVENT_FULL`, but also possibilities like `ENROLLMENT_WINDOW_CLOSED` — are not represented in the v1 contract. If a sub-event hits a published cap or its enrollment window expires, the current behavior is whatever `subEvent.addEventEntry` does (likely silent success, or an unrelated DB constraint failure surfacing as `INTERNAL_ERROR`).
- **Why we shipped it**: BAD-21 closed the v1 error-code list to five values to ship a small, reviewable contract. Capacity is a separate product concern with its own validation rules and its own UX. No business rule for capacity is currently configured.
- **Fix**: when product introduces enrollment caps or windows, extend the closed list (e.g. add `SUB_EVENT_FULL` with `extensions: { subEventId, capacity, currentCount }`) and add a check in the resolver before the write path. Add a corresponding case to the FE translation map and to the resolver spec.
- **Status**: open. **Owner**: unowned.

### Team: no DB uniqueness on `Teams(link, season)`

- **Where**: [packages/backend-database/src/models/team.model.ts](../packages/backend-database/src/models/team.model.ts) (no `@Unique` on `(link, season)`), [packages/backend-graphql/src/resolvers/team/team.resolver.ts](../packages/backend-graphql/src/resolvers/team/team.resolver.ts) (idempotency short-circuit). The legacy `teams_unique_constraint` on `(clubId, teamNumber, type)` was dropped entirely in `database/migrations/20230520140833-removing teams constraint.js`; there is currently no DB-level uniqueness on the `Teams` table.
- **What**: A team is meant to be unique per `(link, season)` (the cross-season continuity key plus the season). The `002-team-resolver-improvements` change enforces this _only_ at the application layer via `Team.findOne({ where: { link, season } })` inside a Sequelize transaction at the API's default isolation level. Two truly simultaneous `createTeam` calls for the same `(link, season)` could both pass the read-back check before either commits and produce two team rows.
- **Why we shipped it**: scoped as a contract/idempotency fix, not a schema change. Adding a `UNIQUE` partial index requires a migration plus a one-time dedupe of any existing duplicates (we don't know yet whether prod has any), plus catching `SequelizeUniqueConstraintError` and translating it into the idempotent-success path. Out of scope for this fix; observed concurrency profile (single user clicking submit) does not warrant the change today. Mirrors the BAD-21 enrollment decision.
- **Fix**: add a migration introducing `CREATE UNIQUE INDEX teams_link_season_unique ON public."Teams" (link, season) WHERE link IS NOT NULL`. Pre-run a dedupe SELECT to surface any colliding rows; resolve manually before applying. Update the resolver's catch path to translate `SequelizeUniqueConstraintError` into the `alreadyExisted: true` success path (re-fetching by `(link, season)` to populate `teamId` / `clubId`). Add an integration test that fires two concurrent `createTeam` calls and asserts exactly one row.
- **Status**: open. **Owner**: unowned.

### Enrollment validation: cross-request caching deferred

- **Where**: `packages/backend-competition/enrollment/src/services/cache/enrollment-validation-cache.service.ts`. Reference: `specs/028-gate-enrollment-validation/`.
- **What**: `EnrollmentValidationCacheService` collapses duplicate `(clubId, season)` lookups _within a single GraphQL request_ (DataLoader-style) but has no cross-request cache. A second `enrollmentValidation(validate: true)` call in a separate request recomputes the full club-wide validation from scratch.
- **Why we shipped it**: the primary goal of feat-028 was to eliminate unwanted computation entirely (default `null`). Cross-request caching is out of scope per spec (research R-003); it requires cache-invalidation semantics (enrollment changes, player-roster edits, team-delete) that carry meaningful coordination risk.
- **Fix**: introduce a TTL-backed Redis cache keyed on `(clubId, season, systemId)`; invalidate on `createEnrollment`, `updateTeam`, and player-roster mutations. Assess cache-stampede risk under concurrent enrollment wizard sessions.
- **Status**: open. **Owner**: unowned.

### Turborepo migration deferrals (feature 036)

- **Where**: repo tooling — `turbo.json`, root `package.json`, `eslint.config.js`.
- **What**: three knowing deferrals from the Nx→Turborepo cutover: (1) no
  remote/shared Turborepo cache (local cache only, per spec FR-018); (2)
  `nestjs-i18n` pinned `~10.5.1` because 10.8.x's stricter `translate()` key
  typing breaks `backend-assembly` — upgrading is a standalone change with its
  own type fixes; (3) `@typescript-eslint/no-explicit-any` downgraded to warn
  and `no-require-imports` off, matching the old @nx/typescript baseline
  (FR-004 lint parity) instead of typescript-eslint 8 recommended.
- **Why we shipped it**: the migration's contract was parity, not upgrades;
  each deferral is an independent improvement with its own blast radius.
- **Fix**: (1) adopt Turborepo Remote Cache when CI time hurts; (2) bump
  nestjs-i18n + fix key typings; (3) re-tighten lint rules and fix the ~9
  violations. Each is a small standalone PR.
- **Status**: open. **Owner**: unowned.

### Database: indexes of the 2026 index migrations not declared on the models

- **Where:** `database/migrations/20260521000000-add_ranking_place_lookup_index.js` (`ranking_places_system_player_date_idx`) and `database/migrations/20260612000000-add_player_encounter_lookup_indexes.js` (`encounter_game_leader_idx`, `encounter_temp_home_captain_idx`, `encounter_temp_away_captain_idx`, `teams_captain_idx`).
- **What:** AGENTS.md asks index migrations to declare the same index on the model, so `sync()` in tests matches production. These two migrations predate that rule (S2, BAD-412) and their indexes are not on the `RankingPlace`, `EncounterCompetition` and `Team` models. The S2 migrations do declare theirs.
- **Why shipped:** S2 added the rule while touching other models; adding these was out of its scope. Tests do not depend on these indexes today.
- **Fix:** add them as `@Index` or `@Table({ indexes })` on the three models (mind that `@Table({ indexes })` replaces the `@Index` decorators) and add them to `packages/backend-database/src/models/s2-indexes.spec.ts` or a sibling spec. Revisit when a test needs one of them, or on the next change to these models.

### Season module: database instants assume midnight-in-Brussels storage

- **Where**: [packages/utils/src/lib/season/calendar.ts](../packages/utils/src/lib/season/calendar.ts) (`storedInstant`), used by `membershipWindow`, `membershipCheckInstant` and `encounterSeasonWindow` in [season.ts](../packages/utils/src/lib/season/season.ts).
- **What**: memberships and the encounter season window (Twizzit export) are compared as instants at midnight in Brussels (1 July = 30 June 22:00 UTC), because the services run with `TZ=Europe/Brussels` on Render and wrote them that way. Nothing in the database states or enforces that convention. The production check (research R3, 2026-11-25) shows about 90% of rows follow it; about 10% sit at midnight UTC (ranking publications from 2022–2023, membership starts from older uploads), and a few dozen at other times (manual edits).
- **Mitigated for the membership check** (BAD-400): `membershipCheckInstant` is midday on 1 July in Brussels, so a membership that starts on 1 July or ends on 30 June gives the same result in both conventions. The transfer and loan uploads also move the memberships they confirm to midnight in Brussels.
- **Why we shipped it**: spec 039 keeps today's production values, and the midnight-UTC rows give the same results as today (the lookups and checks compare against midnight in Brussels both before and after). Normalizing stored data needs a migration and was out of scope. `storedInstant` names the assumption in one place.
- **Fix**: normalize the midnight-UTC rows to midnight in Brussels with a migration (or store membership and publication dates as `DATE` columns and compare calendar dates), and keep `TZ=Europe/Brussels` on every service until then.
- **Status**: open. **Owner**: unowned.

### Club membership checks warn instead of block

- **Where**: the enrollment rule `PlayerClubRule` ([packages/backend-competition/enrollment/src/services/validate/rules/player-club.rule.ts](../packages/backend-competition/enrollment/src/services/validate/rules/player-club.rule.ts), `onSubmit: "warn"`) and the line-up rule `PlayerClubRule` ([packages/backend-competition/assembly/src/services/validate/rules/player-club.rule.ts](../packages/backend-competition/assembly/src/services/validate/rules/player-club.rule.ts)).
- **What**: C320 art. 44§1 and 52§4 only allow members of the club, or players transferred or loaned to it. Both checks warn instead of blocking.
- **Why we shipped it**: Badman does not get memberships from Twizzit yet. On the production copy, about 3% of the players who played in 2025-2026 had no confirmed membership at their club on the day of the encounter, mostly because it was entered after their first encounter (BAD-460). An error would mark those line-ups and enrollments as invalid.
- **Fix**: make both checks errors once memberships come from Twizzit (S1-V4 e).
- **Status**: open. **Owner**: unowned.

### Ranking lookup: Postgres SQL only runs in opt-in integration specs

- **Where**: [packages/backend-database/src/queries/latest-ranking-places.ts](../packages/backend-database/src/queries/latest-ranking-places.ts) (`findLatestRankingPlaces`).
- **What**: the lookup has two forms. Postgres (production) uses one `LATERAL ... LIMIT 1` per player; SQLite (the unit specs) keeps `ROW_NUMBER()`. The unit specs check the Postgres SQL only as text; it runs for real in the ranking integration specs (`RUN_INTEGRATION_TESTS=1`), which CI does not run.
- **Why we shipped it**: the `LATERAL` form reads 511 instead of 26,620 pages for a club (S2 research C2), and SQLite has no `LATERAL`. Both forms returned identical rows on the production copy and in the integration specs.
- **Fix**: run the integration specs in CI against a Postgres service container, or run the unit specs that load `DatabaseModule` on Postgres.
- **Status**: open. **Owner**: unowned.

### Event: `usedRankingUnit` / `usedRankingAmount` columns still in the database

- **Where**: the columns on `event."EventCompetitions"` and `event."EventTournaments"`. Linear: BAD-450.
- **What**: since BAD-407 nothing reads the events' line-up ranking setting, and since BAD-449 no model or GraphQL type maps it. The columns and their enum types are still in the database; every event has the default (months, 4).
- **Why we shipped it**: migrations run before the new code is deployed, so dropping the columns in the release that stops mapping them would break the old API and workers during the deploy.
- **Fix**: in a release after BAD-449, a migration drops both columns and their enum types; `down` restores them with the default.
- **Status**: open. **Owner**: unowned.

### Event: per-competition moving deadlines no longer read

- **Where**: [packages/backend-database/src/models/event/competition/event-competition.model.ts](../packages/backend-database/src/models/event/competition/event-competition.model.ts) (`changeOpenDate`, `changeCloseDatePeriod1`, `changeCloseDatePeriod2`, `changeCloseRequestDatePeriod1`, `changeCloseRequestDatePeriod2`), the columns on `event."EventCompetitions"`, and the seeder in `database/seeders/utils/entity-builders.ts`.
- **What**: since BAD-423 clubs move encounters inside one window for all competitions, the `movingEncounters` admin setting. No backend check reads the per-competition fields any more, but the model, the GraphQL fields and the columns are still there.
- **Why we shipped it**: the current frontend still reads the fields; removing them from the API would break it.
- **Fix**: once the frontend no longer reads them, remove the fields from the model and the API, then drop the columns in a later release (migrations run before the new code is deployed).
- **Status**: open. **Owner**: unowned.
### GraphQL: older update inputs still use OmitType

- **Where**: the `*UpdateInput` classes in `packages/backend-database/src/models/` that are built as `PartialType(OmitType(Model, [...]))`, for example `PlayerUpdateInput`, `EventCompetitionUpdateInput` and `AvailabilityUpdateInput`.
- **What**: such an input accepts every model field that is not omitted, so a new column becomes writable through the update mutation by accident. Constitution 3.2.0 asks for `PickType` with the editable fields. BAD-469 converted the inputs whose fields could move a record to another club, player or link.
- **Why we shipped it**: converting all of them at once means checking every frontend form against every input; the scope-changing ones were converted first.
- **Fix**: convert an input to `PickType` (and check its scope fields in the resolver) the next time it or its mutation changes; add it to `update-inputs.spec.ts`.
- **Status**: open. **Owner**: S4 (BAD-361), then whoever touches the input.

### Line-up visibility: lists are filtered after paging

- **Where**: `Player.games` in `packages/backend-graphql/src/resolvers/player/player.resolver.ts` and the `games` query in `packages/backend-graphql/src/resolvers/game/game.resolver.ts`, and `EncounterCompetition.assemblies` in `packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts`. Rule: [`docs/lineup-visibility-rules.md`](lineup-visibility-rules.md).
- **What**: games without a result that the caller may not see are removed after the database applied `take` / `skip`. A page can hold fewer rows than `take`, and the next page does not make up for them. `EncounterCompetition.assemblies` has the opposite effect when called with arguments: the status rows of hidden line-ups are added after the paged query, so `take`, `skip` and `order` do not apply to them and the list can be longer than `take`.
- **Why we shipped it**: fix for BAD-485. Who may see a line-up depends on the caller and the encounter, which the list query does not join. No current client pages through unplayed games.
- **Fix**: move the condition into the query (played games, plus the encounters the caller has access to), or give these lists a count that matches.
- **Status**: open. **Owner**: unowned.

### Line-up rules: blocking check and save are not one transaction

- **Where**: `createAssembly` in `packages/backend-graphql/src/resolvers/event/competition/assembly.resolver.ts`. Rule: [`docs/line-up-rules.md`](line-up-rules.md).
- **What**: the blocking line-up rules are checked on the stored line-up merged with the input, and the line-up is saved afterwards without a transaction or lock. Two saves for the same team and encounter at the same moment can each pass the check on their own and together store a line-up that a blocking rule would have refused. The rule settings themselves are changed in a locked transaction.
- **Why we shipped it**: the line-up save has never been transactional; making the check and save one locked transaction means reworking the whole save path. Two people saving the same line-up within the same second is rare, and the errors stay visible on the form and the PDF.
- **Fix**: run the check and the save in one transaction that locks the `Assembly` row (or the encounter) first.
- **Status**: open. **Owner**: unowned.

### Rate limit and query cost: counts per API process, root lists without a page size

- **Where**: `apps/api/src/rate-limit.ts` (BAD-487), the cost model in `packages/backend-graphql/src/query-limits/query-limits.ts` and `ListArgs` in `packages/backend-graphql/src/utils/list.args.ts`.
- **What**: the rate limit counts in memory, per API process: with more than one instance each one allows `RATE_LIMIT_MAX`, so a caller gets that many times more. Root lists (`games`, `encounterCompetitions`, …) and paged results without `take` return every row of the table or filter, since `ListArgs` leaves a missing page size to the resolver. The cost model counts them as `LIST_MAX_TAKE` rows, which keeps the cost limit meaningful, but the database still reads every row. That makes the frontend's encounter and game lists, which send no `take`, cost about 180,000, and `GRAPHQL_MAX_COST` was raised to 400,000 to let them through. Nested lists without `take` (a club's members, an event's encounters) count as 10 rows and can return more.
- **Why we shipped it**: the API runs as one instance, and a shared store (Redis) adds a round trip and a failure mode to every request. Giving root lists a default page size changes what the frontend gets back, so it needs the frontend to page first.
- **Fix**: pass the Redis client as the rate limit's `store` once the API scales out. Give root lists a default `take` (or require one) once the frontend sends it, then lower `GRAPHQL_MAX_COST`; set `@Field({ complexity })` on nested lists that can grow large.
- **Status**: open. **Owner**: unowned.

### Authorization: some reads stay open until the frontend handles a refusal

- **Where**: the `@Public()` markers on GraphQL queries and field resolvers in `packages/backend-graphql/src/resolvers/` (BAD-486, spec 041 R20).
- **What**: every read now declares who may read it, but a few reads that the security assessment listed are declared `@Public()` as they were, although they could be limited to logged-in users or the clubs involved. The list is kept on BAD-486, not in this public repository.
- **Why we shipped it**: the frontend shows these reads today, also on pages that do not require a login, and a refused field is an error it does not handle yet. Closing them first would break screens.
- **Fix**: let the frontend request these fields only where the user may see them and handle `PERMISSION_DENIED` on a field, then give each read its marker (or hide the value inside the resolver), with a test per caller.
- **Status**: open. **Owner**: unowned.

### Team: `membershipType` (regular/backup) still stored and in the API

- **Where**: the `membershipType` column and enum of `public."TeamPlayerMemberships"`, the `membershipType` field on `TeamPlayerMembership` and `PlayerTeamInput`, and the `updateTeamPlayerMembership` mutation. Rule: [`team-player-list-rules.md`](team-player-list-rules.md).
- **What**: since BAD-497 a team has one player list; nothing reads the regular/backup split any more and new rows get the default `REGULAR`. The column, the fields (deprecated) and the mutation are still there.
- **Why we shipped it**: the frontend in production still selects `membershipType`, and migrations run before the new code is deployed.
- **Fix**: once the frontend no longer reads or sends it, remove the fields and the mutation, then drop the column and its enum type in a later release.
- **Status**: open. **Owner**: unowned.

## Frontend

### Team: FE migration of `createTeam` callers (BAD-128)

- **Where**: active frontend repository (separate from this repo). Linear: [BAD-128](https://linear.app/dashdot/issue/BAD-128). Cross-reference: [`docs/enrollment-old-vs-new.md`](enrollment-old-vs-new.md) §10 (mutations) and §13 already flag the missing `createTeams` step in the new flow — BAD-128 is the work that lands those changes.
- **What**: `002-team-resolver-improvements` changes the `createTeam` (and `createTeams`) GraphQL return type from `Team` to `TeamResult { teamId, clubId, alreadyExisted }`, and removes the upsert-on-find behavior (existing teams are no longer updated by `createTeam`). All FE call sites must (a) update their selection sets to `TeamResult`, (b) follow up with `updateTeam` when `alreadyExisted: true` is returned and the caller intends to apply changes, and (c) map the new `extensions.code` values (`CLUB_NOT_FOUND`, `PERMISSION_DENIED`, `PLAYER_NOT_FOUND`, `RANKING_NOT_FOUND`, `INTERNAL_ERROR`) to localized copy.
- **Why we shipped it**: keeping the upsert path inside `createTeam` would have duplicated `updateTeam`'s responsibilities and made idempotency semantics inconsistent with the BAD-21 enrollment fix. The breakage is intentional; FE migration is a coordinated rollout in the active frontend repo.
- **Fix**: complete BAD-128. When closed, delete this entry.
- **Status**: open. **Owner**: tracked in Linear.
