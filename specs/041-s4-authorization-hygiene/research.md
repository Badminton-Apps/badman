# Research: Watertight Authorization, Provincial Rights and Code Hygiene

**Spec**: [spec.md](spec.md) | **Date**: 2026-12-09

The detailed review (endpoint by endpoint) is internal and kept outside this repository. This document records the design decisions that follow from it. Every decision lists what was chosen, why, and what was rejected.

## R1. Where authorization is enforced

**Decision**: an `@Authorize(...policies)` decorator on every mutation and protected REST handler, enforced by one global `PolicyGuard` in `@badman/backend-authorization` that runs after `PermGuard` (which keeps validating the token). Two more markers cover the other cases: `@Public()` (anonymous allowed, replaces `@AllowAnonymous` for routes that need no user) and `@LoggedIn()` (any linked player). A policy is a small object with a `name` and `can(user, context): Promise<boolean>`; helpers build the common ones:

- `global(Permission.X)`: a claim held directly or through a global role;
- `club(Permission.X, scopeOf)`, `team(...)`, `competition(...)`, `province(...)`: the claim prefixed with the id that `scopeOf(args, ctx)` returns;
- named policies for rules that are more than a claim (encounter change by home or away team, game leader within the result window, own profile).

`@Authorize(a, b)` passes when any policy passes. The guard throws `PERMISSION_DENIED` for a logged-in player and `UNAUTHENTICATED` for an anonymous caller. Scope loaders cache the loaded entity on the request so the resolver does not load it again.

**Rationale**: one place decides; a resolver cannot forget the check; policies are unit-testable without a resolver; the declaration is visible next to the mutation for reviewers.

**Alternatives rejected**:
- Keep the inline `hasAnyPermission` calls and add a lint rule: lint cannot see whether the check covers the right scope, and does not stop a mutation without any check.
- CASL or another authorization library: a new dependency and a second permission vocabulary next to the claim catalog; our rules are claims plus a scope, which the helpers cover.
- Field middleware for mutations: runs per field, not per operation, and cannot refuse before the resolver starts a transaction.

## R2. How "every operation declares a policy" is tested

**Decision**: a Jest test in `@badman/backend-authorization` that walks the TypeScript source of `apps/` and `packages/` with the TypeScript compiler API (already a dev dependency) and fails for every method decorated with `@Mutation` or a REST write (`@Post`, `@Put`, `@Patch`, `@Delete`), and every `@Get` in a controller outside an allow-list of public controllers, that has none of `@Authorize`, `@Public`, `@LoggedIn`. It prints file, class and method.

**Rationale**: runs in the normal unit test job without a database or a booted app; fast; error messages point at the source line.

**Alternatives rejected**: booting the Nest app and reading metadata from the GraphQL schema (needs database config and is slow in CI); an ESLint plugin (the repo's lint is moving to Biome in BAD-328, so a custom ESLint rule would be thrown away).

## R3. Permission constants and the catalog test

**Decision**: `packages/utils/src/lib/permissions.ts` declares every claim once: name and claim type (`global`, `club`, `team`, `competition`), re-exported from `packages/backend-authorization/src/permissions.ts`. It lives in `@badman/utils` because `@badman/backend-database` uses it for field visibility and cannot depend on the authorization package. Policies only accept these constants. Two tests:

1. unit: every permission a policy helper is given exists in the list, with a matching scope (a club-type claim only in `club(...)`, and so on);
2. integration (`RUN_INTEGRATION_TESTS=1`, dev database after migrations): the list equals `security."Claims"`, so a migration that adds or removes a claim must update the list.

**Rationale**: catches strings that can never match (the review found several) at test time.

**Alternatives rejected**: parsing the claim migrations in a unit test (fragile; claims were inserted by many migrations and by hand); generating the list from the database at build time (build would need a database).

## R4. Error codes and the central formatter

**Decision**: use the existing `ErrorCode.PERMISSION_DENIED` and `ErrorCode.UNAUTHENTICATED`; add `NOT_FOUND`. One Apollo `formatError`:

- `GraphQLError` with a registry code: passed through unchanged;
- Nest `UnauthorizedException` → `UNAUTHENTICATED`, `ForbiddenException` → `PERMISSION_DENIED`, `NotFoundException` → `NOT_FOUND`, `BadRequestException` → `BAD_USER_INPUT` (keeps today's throws working during the move);
- anything else → `INTERNAL_ERROR` with a generic message; the original is logged with the request id and sent to Sentry.

REST gets an equivalent exception filter that maps to HTTP 401/403/404/400/500 with the same codes in the body. Plain `Error`s that clients must react to become classified errors (FR-021); errors inside workers stay plain.

**Rationale**: the frontend already handles `PERMISSION_DENIED` for some mutations; one code for "not allowed" everywhere removes its workaround for `UNAUTHENTICATED`.

## R5. Claiming a player profile (FR-006, option A)

**Decision**:
- `claimAccount` asks Auth0's `/userinfo` endpoint with the caller's access token for `email` and `email_verified` (the access token itself carries no email). When the email is verified and equals the player's email (trimmed, case-insensitive), the profile is linked at once.
- Otherwise a `ProfileClaimRequest` (pending) is stored. It can be approved or rejected by a global admin (`edit-any:player`) or an admin of a club where the player has an active membership (`<clubId>_edit:club`).
- `Players.sub` gets a partial unique index (`WHERE sub IS NOT NULL`), so one login links one profile. Before the migration, a read-only check on the production copy lists duplicate `sub` values (aggregate count only).
- A login with a pending request cannot open a second one.

**To verify during implementation**: that the frontend's Auth0 login requests the `openid email` scopes (needed for `/userinfo` to return the email).

**Alternatives rejected**: an Auth0 Action adding email to the access token (needs Auth0 tenant changes outside this repository); trusting an email sent by the client.

## R6. Update inputs that cannot change scope (FR-007)

**Decision**: update inputs are built with `PickType(Model, [editable fields])` instead of `PartialType(OmitType(Model, [...]))`, which keeps constitution principle I (inputs derived from the model) while listing only editable fields. Scope changes get their own operations with a policy on both the old and the new scope (for example moving a team to another club is global-only; confirming a membership needs `change:transfer`). Location links check that the location belongs to the same club.

**Rationale**: a new model column no longer becomes writable by accident.

**Refinement (BAD-469)**: fields the frontend sends back with every save (`clubId`, `confirmed`, `captainId`, preferred locations, `locked`, a player's `sub`) stay in the input and are checked only when the value changes, so the forms keep working without a coordinated frontend release. Fields nobody sends are removed. The details are in contracts/graphql-changes.md.

## R7. Personal data on every player type (FR-009 to FR-013)

**Decision**:
1. First, a runtime test (`Test.createTestingModule` with the GraphQL module and mocked models) that queries `email`, `phone`, `birthDate` and `sub` through `Player`, `PlayerTeam`, `PlayerClub`, `GamePlayerMembershipType` and `PlayerRankingType`. It settles whether field resolvers on `Player` reach the subtypes.
2. Move the visibility rule to field middleware declared on the model's `@Field` options (`middleware: [protectedField('email')]`), which `@nestjs/graphql` copies to every subtype. Where a resolver builds plain objects with `toJSON()`, map them through one `toPublicPlayer()` that drops protected fields unless allowed.
3. `sub` stops being a GraphQL field; `claims`, `roles`, `permissions`, `setting` and push subscriptions are only visible to the player and to `edit:claims` holders. Reading `setting` no longer creates a row.
4. `ListArgs`: `where` and `order` keys are checked recursively against a deny list of protected columns (`email`, `phone`, `birthDate`, `sub`, and per-model additions); `take` is capped at 500 (configurable). The cap is checked against the frontend's largest list request before release.
5. Notification queries are always filtered on the caller.

**Alternatives rejected**: a separate public player type (large frontend change); removing the fields (club admins need them).

## R8. Production GraphQL and HTTP settings (FR-014)

**Decision** (corrected 2026-12-22, BAD-470): request variables are never sent to usage reporting, and stack traces are left out of error responses on staging and production (`includeStacktraceInErrorResponses`; Apollo Server 5 ignores `debug`). Introspection is controlled by `GRAPHQL_INTROSPECTION` and stays on by default: the frontend's `prebuild` and `build` run code generation against `BACKEND_URL` (or `NEXT_PUBLIC_BACKEND_URL`), the API the frontend is built against, so a deployed frontend build needs introspection on its API. It can go off once the frontend builds from a committed schema (BAD-501). CORS origins come from `CORS_ORIGINS`, each entry an exact origin checked at boot; while it is unset every origin stays allowed, so an environment keeps working until it is configured (BAD-432).

## R9. Authentication plumbing (FR-016 to FR-018)

**Decision**:
- The JWKS lookup uses the `kid` from the token header (with the `jwks-rsa` cache), so Auth0 key rotation needs no deploy.
- When the token is valid but no player has that `sub`, `request.user` stays empty and the payload goes to `request.authPayload`; only `claimAccount` reads it.
- An `AnonymousUser` class replaces the stub; it fails every permission check in every environment. Developers get rights locally through the admin seeder, not a bypass.
- `Role.locked` is enforced by the role policies: only `edit:claims` holders change locked roles.

## R10. Cascading deletes (FR-023)

**Decision**: one migration changes these foreign keys from `CASCADE` to `SET NULL`:
- `EncounterCompetitions.enteredById`, `acceptedById`, `gameLeaderId` → `Players`;
- `Teams.captainId` → `Players`;
- `system."Logs".playerId` → `Players`;
- `Teams.prefferedLocationId`, `prefferedLocation2Id` → `Locations`;
- `EncounterCompetitions.locationId`, `originalLocationId` → `Locations`;
- `EncounterChangeDates.locationId` → `Locations`;
- `Games.courtId` → `Courts`.

It changes `Teams.clubId` → `Clubs` and the encounter's home/away team → `Teams` to `RESTRICT`, so a club or team with history can only be soft deleted. The models declare the same actions, so `sync()` in tests matches production. Before switching, a read-only check on the production copy counts orphan rows that would block the change.

**Rationale**: these references are history, not ownership. Soft delete (R11) stops normal deletes, but a script, purge or admin action must not cascade either.

## R11. Soft delete (FR-022 to FR-025)

**Decision**: Sequelize `paranoid: true` (adds `deletedAt`) on `Club`, `Player`, `Team`, `Location`, `EventCompetition` and `EventTournament`, plus `deletedById`.

- Unique indexes on slugs and natural keys (club number, member id, `Players.sub`, `visualCode`) become partial (`WHERE "deletedAt" IS NULL`), created concurrently through the index helper.
- Sync looks records up with `paranoid: false`. When it finds a soft-deleted record that the federation still has, it restores it and writes an audit entry instead of creating a duplicate.
- Raw SQL queries on these tables (about 20, including search) get a `"deletedAt" IS NULL` filter; a test lists raw queries on paranoid tables.
- `remove*` mutations soft delete. New `restore*` mutations are global-only.
- Children stay as they are; queries that list children through a deleted parent hide them where the parent is required.

**Alternatives rejected**: an `isDeleted` flag with hand-written filters (every query has to remember it); an archive table (restoring has to recreate relations).

## R12. Provincial rights (FR-026 to FR-030)

**Decision**: option a1 from the review.
- A `public."Provinces"` table (Badminton Vlaanderen plus the provinces it works with), each with a UUID, ISO code (`BE-VLG`, `BE-VAN`, `BE-VBR`, `BE-VLI`, `BE-VOV`, `BE-VWV`), name and a `delegatedToBv` flag (C320 art. 3§3).
- `EventCompetition.provinceId`, filled from `state` by migration; `copyEventCompetition` copies it; sync leaves new events without a province and lists them for admins (FR-030).
- `SecurityType.PROVINCE` and `Claim.type` province, added in a migration of their own (`ALTER TYPE ... ADD VALUE` cannot share a transaction with its use).
- Roles with `linkType = province` link to a province, so permissions read `<provinceId>_<claim>`.
- One `CompetitionScopeService.provinceOf(entity)` resolves encounter → draw → sub-event → event → province, request-cached. The `competition(...)` policy helper accepts `[global, <eventId>_claim, <provinceId>_claim]`. A competition without a province only accepts the global claim (fails closed).

Which claims become provincial, who assigns provincial roles and how delegation works wait on Badminton Vlaanderen's answers. The structure is built first with the claims marked "pending BV".

**Alternatives rejected**: province code in `Role.linkId` as text (breaks the uuid joins); copying competition roles every season (yearly upkeep, nothing checks competition scopes today); a province attribute on the user (fails open when a check is forgotten).

## R13. Queues and failed jobs (FR-031 to FR-034)

**Decision**:
- `BullModule.forRoot` gets `defaultJobOptions`: `attempts: 3`, exponential backoff from 60 s, `removeOnComplete: { age: 7 days, count: 1000 }`, `removeOnFail: { age: 30 days }`.
- Jobs that are not safe to retry set `attempts: 1` explicitly with a comment. The ranking places calculation is one of them, because it deletes before it writes.
- A shared `BaseProcessor` with an `@OnQueueFailed` handler logs with the job id and reports to Sentry once the last attempt fails. The ranking and Flanders workers get Sentry set up like the API and sync worker.
- The admin queue view lists every queue, points and places included.
- Every `queue.add` is awaited.

Bull 4's `KeepJobsOptions` supports age-based retention.

**Change during implementation (BAD-476)**: retention is by age only, without `count: 1000`. When a job finishes, Bull trims the queue's whole completed or failed set, not only that job. A count would evict jobs that `TransactionManager` and `job.finished()` callers still wait on (an evicted job is neither completed nor failed, so they wait forever), and failed EnterScores jobs that `requestEnterScores` looks up by id. The old per-call counts (`removeOnFail: 1` and `5`) had the same problem and are gone. The places calculation runs once because it stores a new place without an upsert (the delete happens in the ranking update before it queues the jobs). `UpdateRanking`, the jobs inside a shared sync transaction and the per-player `CheckRanking` jobs run once too; `job-policy.ts` gives the reason for each. EnterScores keeps `removeOnComplete: true` and `removeOnFail: false`, because `requestEnterScores` and the retry cron use its job as state. A job counts as finally failed when Bull sets `finishedOn`, which also covers discarded jobs and jobs that stalled too often.

**Alternatives rejected**: a separate dead-letter queue. Bull keeps failed jobs in the queue's failed set, which together with retention, Sentry and the admin retry view gives the dead-letter behaviour without moving jobs.

## R14. Request id and logging (FR-036 to FR-038)

**Decision**:
- A `RequestContext` in `@badman/backend-logging`, on Node's `AsyncLocalStorage`, holds the request id (the `x-request-id` header or a new UUID). It is set by a Fastify hook in the API and by the base processor (the job id) in workers.
- A winston format adds the id to every log line, and Sentry gets it as a tag.
- The production log level defaults to `info` (configurable).
- `console.*` in libraries moves to the shared logger. `backend-generator` keeps `console`, because it runs as a CLI on the GitHub runner.

**Alternatives rejected**: `nestjs-cls`. It would be a new dependency, and `AsyncLocalStorage` covers this.

## R15. Sentry and personal data (FR-037)

**Decision**: `sendDefaultPii: false` in every app. Sentry gets the player id as the user (`Sentry.setUser({ id })`), nothing else. Request bodies and variables are not attached.

## R16. Audit entries (FR-035)

**Decision**: reuse `system."Logs"` (the `Logging` model) with new `LoggingAction` values: `RoleChanged`, `RoleMembersChanged`, `RoleDeleted`, `ClaimChanged`, `RecordDeleted`, `RecordRestored`, `ProfileClaimed`, `ProfileClaimDecided`, `ProfileUnlinked`. `meta` holds `{ entity, id, actorId, before, after, requestId }` (see data-model.md). Entries are written through one service in `@badman/backend-database`, so the API and the workers write the same shape. `playerId` (the actor) becomes `SET NULL` (R10), so entries outlive the player; `meta.actorId` keeps who it was. Entries are written in the transaction of the change. A deleted profile keeps only its member id in the entry (to confirm with Badminton Vlaanderen). The claim changes that are already logged to Logtail also get an audit row.

**Alternatives rejected**: a new audit table. `Logs` already serves this purpose for encounter changes and game deletes.

## R17. `any` in production code (FR-039)

**Decision**: `@typescript-eslint/no-explicit-any: error` for files outside `*.spec.ts`, `__tests__` and `_testing`. The 8 `as any` and about 20 `: any` get proper types or `unknown` with narrowing. When BAD-328 moves lint to Biome, the rule carries over as `noExplicitAny`.

## R18. Delivery order

1. **Policy framework:** `@Authorize`, the guard, the declaration test, `PERMISSION_DENIED`, the formatter and the constitution amendment.
2. **Security fixes:** closing unchecked writes plus the profile claim flow, scope-safe inputs, personal data, and the authentication plumbing.
3. **Move every check to a policy:** convert the remaining hand-written checks, with permission constants and the catalog test.
4. **Delete safety:** the cascade migration, then audit entries and the request id, then soft delete.
5. **Queues; error classification and `any`.**
6. **Provinces**, once Badminton Vlaanderen answers. The data model can land earlier.

Rationale:
- The framework comes first, so the security fixes are written in their final form once.
- Audit entries come before soft delete, because restores write audit entries.
- Provinces depend on outside answers.

## R19. Line-up visibility (FR-040)

**Decision**: one visibility rule for line-ups of encounters that have not been played, checked on the read side in one place. Every read path that returns a saved line-up, or the players of a game without a result, asks that check. BAD-485 adds the check first. S4 (BAD-470) takes it over once it is in `feat/refactor` (main → develop is merged by hand for now, then develop → feat/refactor) and makes it a named policy, `lineupVisible`, in `GQL/resolvers/event/competition/policies/`, called from the read paths, with unit tests like the other policies.

**Cost**: per request, load once what the caller can see: their teams and captaincies, the clubs where they hold `edit:team` or `enter:results`, and the encounters they lead. After the move this goes into the request cache from R1. Games with a result skip the check, so lists of played games cost nothing extra.

**The rule**: as in spec FR-040, until Badminton Vlaanderen answers on BAD-485.

**Tests**: one case per role in FR-040, before and after the planned start: own captain, own temporary captain, own roster player, own club's `edit:team` and `enter:results` holders, `change-any:encounter` and `edit-any:club` holders; the opposing captain, roster player and club team admin; the game leader before and after the start; an unrelated player; anonymous. Plus: a moved encounter follows its new start, players of games with a result stay public, and a played encounter keeps the saved line-up limited. Each on the saved line-up and on the players of games without a result.

**Alternatives rejected**: changing when games are created. It does not cover the saved line-up, and the result form needs the pre-filled games.

## R20. Reads declare a policy (FR-001a, BAD-486)

**Decision**: queries and field resolvers carry a marker like mutations. The declaration scanner and the runtime metadata test cover `@Query` and `@ResolveField`, and `PolicyGuard` refuses an unmarked read. Guards run on field resolvers (`fieldResolverEnhancers: ["guards"]`), so a field's marker is enforced. `PermGuard` marks the request once it has checked the token and returns at once on later calls. Every existing read was declared in one go: public data `@Public()`, and reads with an existing rule the matching marker. Reads that hide data for some callers keep doing so inside (field middleware or the resolver), declared `@Public()`, because refusing a field is an error the frontend would have to handle.

**What changed for callers**: only reads no frontend screen uses for those callers. The list of worker services now needs the job right, and the team index calculation refuses anonymous callers through its marker instead of inside (same `UNAUTHENTICATED` code). The reads the security assessment listed without a rule (comments, encounter change requests, who entered or accepted a result, role members, hall availability, settings) stay as they are for now: the frontend shows them, and closing them needs a frontend change first.

**Cost**: about 4 µs per field resolver call, measured on 6000 calls of a trivial resolver (55 ms without guards, 78 ms with). A list of 500 encounters with six field resolvers each adds about 11 ms.

**Alternatives rejected**:
- Field markers checked only by the tests, not at runtime: an `@Authorize` on a field would look enforced without being so.
- A global field middleware: it runs on every scalar field too, not only on resolver methods.
- An allow-list of undeclared reads that only shrinks: not needed, because every read was declared at once.

