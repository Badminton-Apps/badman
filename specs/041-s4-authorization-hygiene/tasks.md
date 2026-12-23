# Tasks: Watertight Authorization, Provincial Rights and Code Hygiene

**Input**: [spec.md](spec.md), [plan.md](plan.md), [research.md](research.md), [data-model.md](data-model.md), [contracts/](contracts/)
**Tests**: tests come first for every code change (house rule). Migrations are checked on the dev database (`up`, `up`, `down`, `down`, `up`) and, where data matters, with read-only aggregate queries on the local production copy.

Each phase is one ticket (one branch off `feat/refactor`, stacked where phases touch the same files). Phases 3 to 6 can run in parallel after phase 2. The list of affected operations for phases 3 to 5 is in the internal S4 survey, outside this repository; PRs describe fixes in general terms.

`BA` = `packages/backend-authorization/src`, `GQL` = `packages/backend-graphql/src`, `DB` = `packages/backend-database/src`.

## Phase 1: Setup

- [x] T001 Spec, plan, research, data model, contracts and quickstart in specs/041-s4-authorization-hygiene/ (PR #1228)
- [x] T002 Tickets BAD-467 to BAD-478 under BAD-361; questions for Badminton Vlaanderen on BAD-478, BAD-395 and BAD-396

## Phase 2: Foundational: policy framework (BAD-467, slice 1)

**Purpose**: the markers, the guard and the error formatter that every later phase uses. Blocks phases 3 to 7, 9 and 12.

- [ ] T003 Test BA/policies/policies.spec.ts: `globalClaim`, `clubClaim`, `teamClaim` and `selfPlayer` grant and refuse (a marker with several policies passes when one does) as in contracts/authorization.md (direct claim, role claim with link id, wrong scope, anonymous)
- [ ] T004 Policy types and helpers in BA/policies/ (`Policy`, `PolicyContext`, `globalClaim`, `clubClaim`, `teamClaim`, `selfPlayer`; named so they do not shadow Node's `global` and the DOM's `self`); `competition` and `province` helpers are added in phase 13
- [ ] T005 Test BA/decorators/authorize.decorator.spec.ts: `@Authorize`, `@Public`, `@LoggedIn` store their metadata; a handler may carry only one marker
- [ ] T006 Markers in BA/decorators/authorize.decorator.ts; export from BA/decorators/index.ts and BA/index.ts
- [ ] T007 Test BA/guards/policy.guard.spec.ts: no marker → pass through (legacy, until phase 7); `@Public` → pass; `@LoggedIn` without a player → `UNAUTHENTICATED`; `@Authorize` anonymous → `UNAUTHENTICATED`; logged in, no policy passes → `PERMISSION_DENIED`; one passes → pass; GraphQL and HTTP contexts; scope loader results cached on the request
- [ ] T008 `PolicyGuard` in BA/guards/policy.guard.ts, registered as a second `APP_GUARD` after `PermGuard` in BA/authorization.module.ts
- [ ] T009 Test apps/api/src/authorization-declarations/scanner.spec.ts on fixture sources: a `@Mutation` or REST write without a marker is reported with file, class and method; one with a marker is not; the allow-list suppresses listed handlers
- [ ] T010 Declaration scanner (TypeScript compiler API) in apps/api/src/authorization-declarations/scanner.ts and the real test over `apps/` and `packages/` in declarations.spec.ts next to it, with allow-list.ts holding every handler that has no marker today (generated once, sorted). It lives in the API, which depends on every package with operations, so turbo reruns it when any of them changes; excluded from the API build
- [ ] T011 Add `NOT_FOUND` to GQL/utils/error-codes.ts
- [ ] T012 Test GQL/utils/format-error.spec.ts (`hideInternalMessages` stays off until T070 has classified the plain errors the frontend still shows): registry codes pass through; `UnauthorizedException` → `UNAUTHENTICATED`, `ForbiddenException` → `PERMISSION_DENIED`, `NotFoundException` → `NOT_FOUND`, `BadRequestException` → `BAD_USER_INPUT`; anything else → `INTERNAL_ERROR` with a generic message, original logged
- [ ] T013 `formatError` in GQL/utils/format-error.ts, wired in GQL/grapqhl.module.ts
- [ ] T014 Test, then the same mapping for REST in the API's existing global filter, renamed to apps/api/src/app/filters/api-exception.filter.ts (on top of `SentryGlobalFilter`; a second catch-all filter would depend on registration order). `backend-authorization` cannot import the registry, which lives in `backend-graphql`
- [ ] T015 Pilot: put `@Authorize` on one existing mutation and one REST route whose checks are already correct (keep their inline check for now), with tests asserting `PERMISSION_DENIED` through the `authorizationOutcome` test helper (BA/_testing/), to prove the guard end to end: the FAQ mutations and `GET /export/teams`
- [ ] T016 Constitution v3.0.0 in .specify/memory/constitution.md (principle III: declared policies; principle IV: `PERMISSION_DENIED` case; stack: writes deny by default), Sync Impact Report, and AGENTS.md (Auth Flow, Resolver Pattern, Resolver test convention) in the same commit
- [ ] T017 `pnpm turbo run lint test build --filter=@badman/backend-authorization --filter=@badman/backend-graphql --filter=api`; boot the API locally and run the quickstart US1 check on the pilot mutation

**Checkpoint**: new and changed operations can declare policies; nothing existing changes behaviour except the error formatting.

## Phase 3: Close unchecked writes and the profile claim flow (BAD-468, slice 2, US1)

- [x] T018 [US1] Per unchecked or login-only operation (internal list): resolver or controller test for anonymous, logged in without the claim, and with the claim; then add `@Authorize`/`@LoggedIn` and remove it from the allow-list
- [x] T019 [US1] Comment creation: the whole write in one transaction, policy per link type (test first)
- [x] T020 [US1] Migration: partial unique index on `Players.sub` (`WHERE sub IS NOT NULL`), concurrently; read-only duplicate count on the production copy first (5 duplicates were found in S2: resolve or exclude before the index)
- [x] T021 [US1] Model and migration for `ProfileClaimRequest` in DB/models/personal/profile-claim-request.model.ts (data-model.md)
- [x] T022 [US1] Test, then an Auth0 `/userinfo` client in BA/services/auth0-userinfo.service.ts (email, email_verified; timeout; no logging of the token)
- [x] T023 [US1] Tests, then `claimAccount` per contracts/graphql-changes.md (linked, pending, already linked, idempotent pending), plus `profileClaimRequests` and `decideProfileClaimRequest` in GQL/resolvers/player/
- [ ] T024 [US1] BAD-395: role management policies per the assumption of 2026-12-21 (R-V2: only Badminton Vlaanderen and holders of the explicit role right; edit rights on the linked club, team or competition do not give it) until Badminton Vlaanderen answers otherwise, tests per mutation
- [x] T025 [US1] Frontend ticket: profile claim result and the approval screen (BAD-479)

## Phase 4: Scope-safe update inputs (BAD-469, slice 3, US2)

- [x] T026 [P] [US2] Per affected update mutation: test that a scope field is refused; then `PickType` input with the editable fields only
- [x] T027 [US2] Tests, then `moveTeamToClub`, `setTeamCaptain`, `confirmClubPlayerMembership`, `relinkRole` with their policies (contracts/graphql-changes.md)
- [x] T028 [US2] Location links only accept a location of the same club (test first)
- [x] T029 [US2] Frontend ticket for the removed input fields and the new operations (BAD-481)

## Phase 5: Personal data (BAD-470, slice 4, US3)

- [x] T030 [US3] (#1234) Runtime test with the GraphQL module and mocked models: protected fields through `Player`, team roster, club members, players of a game with a result, and line-up validation, anonymous and as the player
- [x] T031 [US3] (#1234, on the model in DB/player-field-visibility.ts) Field middleware `protectedField` in GQL/utils/protected-field.ts on the model `@Field` options in DB/models/player.model.ts; `toPublicPlayer()` where resolvers build plain objects
- [x] T032 [US3] Restrict `claims`, `roles`, `permissions`, `setting` (#1234); reading `setting` no longer creates a row (BAD-470). `sub` stays a field: others get a fixed placeholder for a linked profile (#1234), which the frontend uses to tell a linked profile from an unlinked one
- [x] T033 [US3] (#1234) Notification queries filtered on the caller (tests first)
- [x] T034 [US3] `ListArgs` deny list for protected keys in `where` and `order` (#1234) and a `take` cap (500, `LIST_MAX_TAKE`) in GQL/utils/list.args.ts (BAD-470). The frontend sends at most a table page; a list without `take` is left to its resolver, because a club has up to ~670 members and an event up to ~2,500 encounters; the players search keeps its own default (25) and maximum (200)
- [x] T035 [US3] Downloads with personal data get a policy: ranking exports (#1234); enrollment, average level, exceptions and locations exports (BAD-470)
- [x] T036 [US3] (BAD-470) Production settings in GQL/graphql-server-settings.ts (no variables to usage reporting, no stack traces on staging and production via `includeStacktraceInErrorResponses`, introspection behind `GRAPHQL_INTROSPECTION`) and CORS origins from `CORS_ORIGINS` in apps/api/src/cors.ts; both documented in .env.example. Introspection stays on until the frontend builds from a committed schema (BAD-501; the frontend build introspects the API it is built against); `CORS_ORIGINS` unset still allows every origin, so each environment sets it (BAD-432)
- [ ] T037 [US3] BAD-396: enrollment read policies per the assumption of 2026-12-21 (R-V1: what the app shows today; a club's enrollment details for Badminton Vlaanderen, the club itself and holders of the enrollment claims) until Badminton Vlaanderen answers otherwise. Its own ticket, not part of BAD-470
- [x] T038 [US3] Frontend ticket: handle `null` protected fields (BAD-492)
- [x] T080 [US3] (#1233; read-path test in BAD-470) Line-up visibility (FR-040, research R19): tests per role before and after the planned start (list in R19), then, once the BAD-485 check is in `feat/refactor`, route every read of a saved line-up or of the players of a game without a result through the `lineupVisible` policy; a test lists those read paths; follow Badminton Vlaanderen's answer on BAD-485
- [x] T081 [US3] Frontend ticket: empty line-ups and games without players on upcoming encounters (BAD-492)

## Phase 6: Authentication plumbing (BAD-471, slice 5, US4)

- [x] T039 [P] [US4] Test, then select the JWKS key by the token's `kid` in BA/decorators/auth.decorator.ts
- [x] T040 [US4] Test, then a valid token without a player leaves `request.user` empty and sets `request.authPayload`; `claimAccount` reads the payload
- [x] T041 [US4] Test, then `AnonymousUser` in BA/decorators/user.decorator.ts that fails every check in every environment (dev bypass removed)
- [x] T042 [US4] Test, then locked roles only editable by `edit:claims` holders

## Phase 7: Convert every check to a policy (BAD-474, slice 6, US1)

- [x] T043 [US1] `Permission` constants in BA/permissions.ts (defined in `@badman/utils` and re-exported from BA, because `@badman/backend-database` uses them for field visibility and cannot depend on BA) for every claim in `security."Claims"` (after BAD-393 and BAD-370), with claim type
- [x] T044 [US1] Catalog unit test BA/__tests__/permissions.spec.ts (every permission used by a policy exists with a matching scope type) and integration test BA/__tests__/permissions.integration.spec.ts (constants equal the dev database's claims)
- [x] T045 [US1] Per resolver file: move every inline `hasAnyPermission` to `@Authorize` with existing resolver tests kept green, plus a refused-caller test where missing; fix the permissions that can never match on the way
  - Note: 13 operations are `@LoggedIn()` and decide the permission inside with `holds()` (contracts/authorization.md), because the right depends on data the operation loads itself or an error contract comes first: `createTeam` and `createTeams` and `submitEnrollment` (`CLUB_NOT_FOUND` before `PERMISSION_DENIED`); `createEnrollment` (club rights and the enrollment window, in the service); `createAssembly` (team captain or club rights); `proposeEncounterChangeDates`, `triageEncounterChange` and `finalizeEncounterChange` (home or away side of the encounter); `updateGameLeader`, `updateTempTeamCaptain` and `updateEncounterCompetition` (side, edit window and game leader); `createGame` and `updateGame` (result-entry rules, docs/result-entry-rules.md).
- [x] T046 [US1] Same for REST controllers
- [x] T047 [US1] Empty the allow-list; the declaration test now covers everything; switch the guard so a missing marker on a mutation or REST route fails; add a runtime test that boots the API module metadata and checks every route and mutation has a marker (catches composite decorators and inherited routes the static scanner cannot see)
- [x] T048 [US1] Update docs/admin-permissions.md from BA/permissions.ts

## Phase 8: Cascade fixes (BAD-472, slice 7, US5)

- [x] T049 [P] [US5] Read-only check on the production copy: orphan counts for every foreign key in data-model.md "Foreign key actions" (2026-12-22: 0 for every key; every key was ON DELETE CASCADE, all columns nullable, no unvalidated keys)
- [x] T050 [US5] Migration database/migrations/20261222100000-safe_delete_foreign_keys.js: constraint names looked up in `pg_constraint`; actions per data-model.md; `down` restores `CASCADE`; up, up, down, down, up on the dev database; both lock their tables with a 5 s lock_timeout (checked on the dev database against a held lock); under 0.5 s on a clone of the production copy
- [x] T051 [US5] Model associations declare the same `onDelete` actions (both sides of each association); a test on `sync()` (SQLite) asserts the actions (packages/backend-database/src/models/safe-delete-foreign-keys.spec.ts)
- [x] T052 [US5] Run the migration on the dev database; delete a player, location and court there and check encounters, teams and games stay (integration test safe-delete-foreign-keys.integration.spec.ts, RUN_INTEGRATION_TESTS=1; also checked on a clone of the production copy). `removeClub`, `deleteTeam` and `deleteTeams` answer a refused delete with `HAS_HISTORY`

## Phase 9: Audit, request id, logging (BAD-473, slice 8, US8)

- [x] T053 [P] [US8] Test, then `RequestContext` on `AsyncLocalStorage` in packages/backend-logging/src/request-context.ts; Fastify hook in apps/api/src/main.ts (`x-request-id` or new UUID)
- [x] T054 [US8] Winston format adds the request id in packages/backend-logging/src/logging.module.ts; production log level `info` by default
- [x] T055 [US8] Sentry: `sendDefaultPii: false`, user id only, request id tag in apps/api/src/instrument.ts and apps/worker/sync/src/instrument.ts; send unclassified field resolver errors to Sentry from `formatError` (they skip the exception filter); `extensions.requestId` and a REST `requestId` on errors
- [x] T056 [US8] New `LoggingAction` values in packages/utils/src/lib/enums/loggingAction.enum.ts; an `AuditService` in GQL/services/audit.service.ts writing `{ entity, id, before, after, requestId }`
- [x] T057 [US8] Tests, then audit entries for role changes, role members, role deletes and claim changes in GQL/resolvers/security/
- [x] T058 [US8] Replace `console.*` in library packages with the shared logger (not backend-generator)

## Phase 10: Soft delete (BAD-475, slice 9, US5)

- [x] T059 [US5] Migrations: `deletedAt`, `deletedById` on the six tables; partial unique indexes (concurrent helper) per data-model.md: 20261223100000-soft_delete_columns.js and 20261223100100-soft_delete_unique_indexes.js; up, up, down, down, up on the dev database; both lock their tables with a 5 s lock_timeout (checked on the dev database against a held lock); about 0.65 s on a clone of the production copy. No team index on link + season: the production copy has 13 duplicate pairs
- [x] T060 [US5] `paranoid: true` on `Club`, `Player`, `Team`, `Location`, `EventCompetition`, `EventTournament`; model index declarations match
- [x] T061 [US5] Test listing raw SQL on paranoid tables; add `"deletedAt" IS NULL` filters (search, dashboard, standings and others): four raw queries found (search, a player's encounters, a sub-event's players, the Twizzit flag reset); only the search filters, the others are history or a reset. The test counts references and filters per file. Relation reads that show history (loaders, association getters, worker includes of home and away, the players of a game in the points calculation) read with `paranoid: false`; lists and lookups by id or slug hide deleted records
- [x] T062 [US5] Sync processors look up with `paranoid: false` and restore with an audit entry (tests per processor): competition and tournament player, event and v2 tournament event steps, entry (club by number, team of the season, base players), v2 tournament games, ranking publications and Twizzit; active records win over deleted ones; the ranking upload (members role per group) restores too. A record whose key an active record took stays deleted and is logged as an error
- [x] T063 [US5] Tests, then `remove*` soft deletes with audit; `restore*` and `deletedRecords` (global only): each `restore*` needs the global delete claim of its type; `createClub`/`createPlayer` refuse the key of a deleted record (`DELETED_RECORD_EXISTS`); `deletedRecords` checks the claim of its type; a restore is refused when an active player or club has the member id or club number; `removeClub` refuses a club with active teams (`CLUB_HAS_ACTIVE_TEAMS`); deleting a team without encounters withdraws its entries; a soft-deleted player's login gets no user (tested)
- [ ] T064 [US5] Quickstart US5 on the dev database; frontend ticket for the restore screens (partly: the API starts with the new schema and refuses anonymous callers; delete, restore and sync restore are covered by the integration tests on the dev database; the run as a global admin needs a test login)

## Phase 11: Queues (BAD-476, slice 10, US7)

- [x] T065 [P] [US7] Test, then `defaultJobOptions` in packages/backend-queue/src/queue.module.ts (research R13); `attempts: 1` with a reason on jobs that are not safe to retry. Done in packages/backend-queue/src/job-policy.ts: `DEFAULT_JOB_OPTIONS`, `JOB_POLICIES` (with a reason per job) and `jobOptions(name)`, used at every `add`. Retention by age only (no count), see R13
- [x] T066 [US7] `BaseProcessor` with `@OnQueueFailed` (log with job id, Sentry on last attempt) in packages/backend-queue/src/; ranking, points, places and sync processors extend it. Named `FailedJobReporter` (job-failure.ts). Only one processor per queue and worker extends it (the sync worker's `GlobalConsumer`), since each subclass adds its own listener
- [x] T067 [US7] Sentry set-up in apps/worker/ranking, apps/worker/belgium/flanders/points and places (same as the sync worker)
- [x] T068 [US7] Queue admin resolver lists every queue (GQL/resolvers/queue/queue.resolver.ts); failed jobs carry `requestId`. `data` returns the ids in the job data only. `removeQueueJob` discards a failed job (FR-033)
- [x] T069 [US7] Await every `queue.add` (tournament and game resolvers), tests first. Also the cron ticks and the ranking sync's `CheckRanking` jobs (one `addBulk`)

## Phase 12: Error classification and `any` (BAD-477, slice 11)

- [x] T070 [P] List plain `Error`s that reach clients (resolvers and the services they call); replace with registry codes, documented in the resolver contracts under specs/; then turn on `hideInternalMessages` in GQL/grapqhl.module.ts. Done (BAD-477): missing or invalid input is `BAD_USER_INPUT`, an unknown record the caller named is `NOT_FOUND` (Nest exceptions in the packages outside backend-graphql), the rest stays `INTERNAL_ERROR`; `hideInternalMessages` follows the deployed environments and hides the message of errors that are not `HttpException`s (a deliberate 5xx `HttpException` keeps its message)
- [x] T071 [P] `@typescript-eslint/no-explicit-any: error` for production files in eslint.config.js; type the existing uses. Done (BAD-477), with `@eslint-community/eslint-plugin-eslint-comments` refusing every comment that would switch the rule off, and apps/api/src/production-lint/no-explicit-any.spec.ts proving both on sample files
- [x] T072 Translations for new user-facing messages through the translation-manager agent; regenerate `i18n.generated.ts` by booting the API. Not needed: no new user-facing message

## Phase 13: Provinces (BAD-478, slice 12, US6)

- [ ] T073 [US6] Migration: `province` added to `enum_Roles_linkType` and `enum_Claims_type` (own migration); `SecurityType`, `Role` and `Claim` models updated
- [ ] T074 [US6] Migration and model `Province` (six rows) and `EventCompetition.provinceId` filled from `state`; `copyEventCompetition` copies it
- [ ] T075 [US6] Test, then `CompetitionScopeService.provinceOf` (encounter, draw, sub-event, event), request-cached
- [ ] T076 [US6] Test, then `competition(...)` and `province(...)` policy helpers in BA/policies/
- [ ] T077 [US6] Per the answers to R-V3: convert the competition actions (about 20) to `competition(...)`, tests for own province, other province, Flemish and no province
- [ ] T078 [US6] Admin list of competitions without a province; sync leaves new events without one
- [ ] T079 [US6] Province roles in the role resolvers; frontend ticket for province roles and the competition's province

## Phase 14: Reads declare a policy (BAD-486, amendment 2026-12-22, FR-001a)

- [x] T082 Spec amendment: FR-001a and the edge case in spec.md, R20 in research.md, slice 13 in plan.md, contracts/authorization.md, AGENTS.md (Auth Flow, Resolver Pattern) and constitution v3.3.0
- [x] T083 Declaration scanner and runtime metadata test cover `@Query` and `@ResolveField`; tests for both kinds and for a REST `@Query` parameter that is not a GraphQL query; `@AllowAnonymous()` only on REST routes
- [x] T084 `PolicyGuard` refuses an unmarked query or field resolver; guards run on field resolvers (`fieldResolverEnhancers`); `PermGuard` checks the token once per request (one shared promise); under a query a field resolver uses the policy cache of its root field, under a mutation a cache of its own; a test starts GraphQL with the API's module options and both guards
- [x] T085 Declare every read: public data `@Public()`; `services` needs `change:job`; `calculateIndex` is `@LoggedIn()`; tests per newly restricted read
- [x] T086 Frontend check: every operation of the frontend still resolves for the callers it serves today; the reads the security assessment listed without a rule stay open until the frontend handles a refusal (questions on BAD-486)

## Dependencies

- Phase 2 blocks 3–7, 9 and 12. Phase 7 needs 3–6. Phase 10 needs 8 and 9. Phase 11 needs 9. Phase 13 needs 7 and the answers on BAD-478.
- Phase 8 is independent and can go any time.
- Phase 14 (BAD-486) needs 5 (personal fields and line-up visibility land first) and 7 (declared policies and the declaration tests).

## Parallel opportunities

- After phase 2: phases 3, 4, 5, 6 (different resolvers; stack where files overlap), and phase 8.
- Within phases: tasks marked [P].

## Implementation strategy

MVP = phases 2 to 6: the framework plus every security fix. Then 7 (all checks declared), 8 to 10 (safe deletes), 11 and 12, and 13 when Badminton Vlaanderen answers.
