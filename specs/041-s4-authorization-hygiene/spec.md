# Feature Specification: Watertight Authorization, Provincial Rights and Code Hygiene

**Feature Branch**: `docs/bad-361-s4-authorization-spec` (spec); implementation branches per ticket off `feat/refactor`
**Created**: 2026-12-09
**Status**: Draft
**Tickets**: parent BAD-361; slices BAD-467 to BAD-478 (see plan.md). Done before this spec: BAD-370 (unchecked club claim removed). Waiting on Badminton Vlaanderen: BAD-395 (role management rights), BAD-396 (which enrollment data is public), BAD-485 (who may see a line-up and from when).
**Input**: User description: "S4 of the backend refactor: make authorization and roles watertight, including provincial autonomy, plus code hygiene (logging, soft delete, failed jobs, error handling, `any`)."

## Context

Badman decides access in each resolver: every mutation calls `hasAnyPermission` with permission strings written by hand. Nothing forces a new mutation or route to check anything, and nothing checks that a permission string can actually be granted. Badminton Vlaanderen asked for authorization and roles to be made watertight, including autonomy for the provinces that run their own competitions (C320 art. 3).

This spec records what a review of the code on 2026-12-09 found, what has to be true afterwards, and how each part is tested.

### Sources

| Source | What it shows |
| --- | --- |
| Code review of `feat/refactor` (2026-12-09) | Every GraphQL mutation, REST route and personal-data field, classified by the check it has. Also logging, deletes, queues, error handling. |
| Local copy of production data | Aggregate counts only: roles and claims per type, competitions per province, rows affected by a delete. |
| Regulations C320 and C100 | Who decides what for provincial competitions. |

**Security note.** This repository is public. The detailed list of affected endpoints is kept in an internal document outside the repository and is not repeated here or in pull requests. Requirements below are written so they can be tested without naming individual weaknesses.

### What the review found

**Authorization.**

- 99 GraphQL mutations, about 20 non-public REST routes, 114 hand-written permission checks.
- Most mutations check a permission that can be granted. A small number of mutations and REST routes check nothing, or only that the caller is logged in.
- Several update mutations accept input fields that move the record to another club, team, player or role. The check runs against the record's current scope, so the change can land outside it.
- Some permission strings can never match a granted claim. The check then only works for global admins; the scoped alternative is dead.
- Some fields return personal data (email, phone, birth date, account id, notification settings, rights) to callers who should not see it. The rules that protect these fields on the `Player` type do not reach every type that carries player data.
- In development the anonymous user passes every permission check. A logged-in user without permission gets the same error code as an expired login.

**Provinces.**

- There is no provincial permission level. A provincial committee member either has no rights in Badman or has global rights that cover all of Flanders.
- No check accepts a permission scoped to a competition. Roles linked to a competition exist (13 roles, 9 players, only in 2023–2024) but grant nothing in the backend.
- `EventCompetition.type` and `state` mark the five main provincial competitions per season. The smaller provincial competitions (youth, seniors, recreational) have neither. Sync never sets them.

**Deletes.**

- No model supports soft delete; clubs, players, teams, locations and events are deleted for good.
- Production has 61 cascading foreign keys, the model code declares 29. Some cascades remove history that has nothing to do with the deleted row: deleting a player removes encounters that player entered, accepted or led; deleting a location removes encounters played there and teams that prefer it.
- On the production copy, deleting a club removes 536 rows on average (up to 5,893) and leaves games without a parent; deleting a competition event removes on average 582 encounters, 3,934 games and 8,424 ranking points.
- Audit rows are deleted together with the player who wrote them.

**Background jobs.** Sync jobs report failures to Sentry and can be retried from the admin screen. The ranking, points and places workers have no failure handling and no Sentry; some jobs delete their failures at once, others keep them forever. Queues have no default retry or retention policy. Some jobs are queued without waiting for the result.

**Logging and errors.** No request id ties log lines together. Claim changes are logged, role changes and deletes are not. Sentry sends personal data by default. About 217 plain `Error`s reach clients with raw messages; there is no central error formatting. Production code has 8 `as any` and about 20 `: any`.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Every write requires the right permission (Priority: P1)

A visitor or a logged-in user without the right claim cannot change anything in Badman. A developer who adds a mutation or REST route has to declare who may call it; forgetting that fails the build instead of shipping an open endpoint.

**Why this priority**: an open write can change rankings, memberships or results for every club. This is the core of "watertight".

**Independent Test**: a test lists every mutation and every non-GET REST route and fails if one has no declared policy. Per previously unchecked endpoint, a test calls it anonymously, as a logged-in user without the claim, and as a user with the claim.

**Acceptance Scenarios**:

1. **Given** an anonymous caller, **When** it calls any mutation or REST write that is not explicitly public, **Then** it is refused and nothing is written.
2. **Given** a logged-in user without the required claim, **When** they call a protected mutation, **Then** they get a `PERMISSION_DENIED` error and nothing is written.
3. **Given** a developer adds a mutation without a policy, **When** the tests run, **Then** the policy test fails and names the mutation.
4. **Given** a check in the code uses a permission string, **When** the tests run, **Then** a test confirms that string can be granted by a claim in the catalog (directly or through a role type), or fails and names it.
5. **Given** a player who wants to link their login to their player profile, **When** they claim a profile, **Then** Badman only links it under the rule in FR-006.

---

### User Story 2 - Rights for one club cannot be used for another (Priority: P1)

A club admin can manage their own club's teams, locations, memberships and roles, and nothing beyond that. Editing a record never moves it, or the people in it, into another club's scope.

**Why this priority**: scope escapes turn a small right into rights over every club.

**Independent Test**: for each update mutation, a test tries to change a scope field (club, team, player, role link, confirmed status, recipient) as a scoped admin and checks it is refused or ignored.

**Acceptance Scenarios**:

1. **Given** an admin of club A, **When** they update a team, location, role or membership of club A and include a field pointing to club B, **Then** the change is refused and nothing is written.
2. **Given** an admin of club A, **When** they edit a membership, **Then** they cannot confirm a transfer or loan; that still needs the transfer right.
3. **Given** an admin of club A, **When** they link a location to a team, **Then** only locations of club A are accepted.

---

### User Story 3 - Personal data is only visible to those who may see it (Priority: P1)

A player's email, phone, birth date, login id, notification settings and rights are visible to the player and to the people whose role requires them, and to nobody else, whichever query or type the data comes through.

**Why this priority**: GDPR, and personal data of minors is involved.

**Independent Test**: for every type that carries player data, a test queries the protected fields anonymously, as another player, as the player, and as an admin, and checks who gets values.

**Acceptance Scenarios**:

1. **Given** an anonymous caller, **When** it queries players through any route (player, team roster, club members, game players, line-up validation), **Then** protected fields come back empty.
2. **Given** a logged-in player, **When** they query their own profile, **Then** they see their own email, phone and settings.
3. **Given** any caller, **When** they filter a list on a protected field, **Then** the filter is refused; list sizes are capped.
4. **Given** a user, **When** they read notifications, **Then** they only get their own.
5. **Given** production, **When** the API runs, **Then** schema introspection is off and request variables are not sent to third parties. *(2026-12-22: introspection stays on until the frontend builds from a committed schema, BAD-501.)*
6. **Given** an encounter that has not been played, **When** a caller outside the visibility rule in FR-040 (for example an anonymous caller or a player of the opposing team) reads the encounter, its games or its line-ups, **Then** they get no line-up: no saved line-up and no planned players in games without a result. Once a game has a result, its players are public again.

---

### User Story 4 - Clear behaviour and errors for anonymous, logged-in and refused calls (Priority: P2)

The frontend can tell "please log in" from "you may not do this" from "this input is invalid", and users see a meaningful message instead of a raw server error.

**Why this priority**: the frontend works around ambiguous codes today; raw messages leak internals.

**Independent Test**: resolver tests assert the error code per failure mode; a test of the error formatter checks that unclassified errors reach the client as `INTERNAL_ERROR` without internals.

**Acceptance Scenarios**:

1. **Given** an expired or invalid token, **When** the client calls the API, **Then** it gets `UNAUTHENTICATED`.
2. **Given** a valid token without the right, **When** the client calls a protected operation, **Then** it gets `PERMISSION_DENIED`.
3. **Given** an unexpected error, **When** it reaches the client, **Then** the client sees `INTERNAL_ERROR` with a generic message, and the full error is logged with the request id.
4. **Given** the development environment, **When** an anonymous caller calls a protected operation, **Then** it is refused like in production.
5. **Given** the identity provider rotates its signing key, **When** users log in afterwards, **Then** tokens keep validating.

---

### User Story 5 - Deleting something by mistake does not wipe history (Priority: P2)

When a club, player, team, location or competition event is removed, it disappears from normal use but can be restored, and the encounters, games, results and ranking points linked to it stay intact.

**Why this priority**: one wrong delete can remove thousands of results and ranking points today, with no way back except a database restore.

**Independent Test**: on a test database, delete each entity type through the API, check that linked history is untouched, that the entity is hidden from normal queries, and that a global admin can restore it.

**Acceptance Scenarios**:

1. **Given** a player who entered and accepted results, **When** the player is deleted, **Then** those encounters remain, with the reference to the player kept or cleared, never deleted.
2. **Given** a club with teams and history, **When** a global admin removes the club, **Then** the club is hidden from lists and search, its history stays, and the admin can restore it.
3. **Given** a soft-deleted club, **When** sync or a user creates a club with the same identifiers, **Then** Badman does not create a duplicate silently; it restores or refuses as defined in the plan.
4. **Given** a location used by encounters, **When** a club admin deletes it, **Then** the encounters and teams that refer to it stay.
5. **Given** a player who wrote audit entries, **When** the player is deleted, **Then** the audit entries stay.

---

### User Story 6 - A provincial committee manages its own competition (Priority: P2)

Members of a provincial sports committee can do, for their province's competitions, what C320 gives the responsible sports committee (moving encounters, results after the entry window, enrollment exceptions, exports), without rights over other provinces or the Flemish competition.

**Why this priority**: committed scope of phase 4, but the exact list of actions depends on Badminton Vlaanderen's answers.

**Independent Test**: with a member of the Antwerp committee, check each provincial action on an Antwerp competition (allowed), a Limburg competition (refused) and the Flemish competition (refused).

**Acceptance Scenarios**:

1. **Given** a member of a province's committee role, **When** they move an encounter in that province's competition, **Then** it is allowed.
2. **Given** the same member, **When** they act on another province's or the Flemish competition, **Then** they get `PERMISSION_DENIED`.
3. **Given** a global admin, **When** they act on any competition, **Then** it is allowed as today.
4. **Given** a competition without a province, **When** a provincial member acts on it, **Then** it is refused (fail closed).
5. **Given** a province that delegated its competition to Badminton Vlaanderen (C320 art. 3§3), **When** a provincial member acts on it, **Then** the outcome follows Badminton Vlaanderen's answer on delegation.

---

### User Story 7 - Failed background jobs are never lost silently (Priority: P3)

When a sync or ranking job fails, it is retried where that is safe, the failure reaches Sentry, and it stays visible to admins until handled, for every worker.

**Why this priority**: a silently failed ranking job means wrong rankings until someone notices.

**Independent Test**: make a job fail in each queue; check retries, a Sentry event, and that the failed job is kept and listed in the admin queue view.

**Acceptance Scenarios**:

1. **Given** any queue, **When** a job is added without options, **Then** a default retry and retention policy applies.
2. **Given** a ranking, points or places job, **When** it fails after its retries, **Then** the failure is reported to Sentry and kept for admins.
3. **Given** failed jobs, **When** they are older than the retention period, **Then** they are removed, so queues do not grow forever.
4. **Given** a resolver that queues a job, **When** queueing fails, **Then** the caller gets an error instead of a silent success.

---

### User Story 8 - Admin changes are traceable (Priority: P3)

When rights, roles or important records change, admins can see who did what and when, and one request can be followed through all its log lines.

**Why this priority**: needed to investigate incidents and disputes; claim changes are already logged, roles and deletes are not.

**Independent Test**: change a role, delete and restore a club; check the audit entries. Make a request; check that its log lines and any Sentry event share one request id.

**Acceptance Scenarios**:

1. **Given** an admin changes a role's claims or members, **When** the change is saved, **Then** an audit entry records who, what, when and the old and new value.
2. **Given** a delete or restore of a club, player, team, location or event, **When** it happens, **Then** an audit entry records it.
3. **Given** any API request, **When** it logs or fails, **Then** all its log lines and its Sentry event carry the same request id.
4. **Given** Sentry, **When** an error is sent, **Then** it carries no personal data beyond the player id.

### Edge Cases

- A public read used by the frontend (calendars, standings, team pages) must keep working anonymously; making reads deny-by-default (FR-001a) must not close public reads: they are declared public.
- Background workers and the CP generator call services without a user; they need an explicit system policy, not the anonymous user.
- A player can hold the same claim through several roles and directly; removing one source must not remove access granted by another.
- Data that is public under C320 (series, calendar, results, and the players of games that have a result) stays public even when it contains player names. A line-up for an encounter that has not been played is not public; FR-040 says who may see it and from when.
- A captain saves a draft line-up days before the encounter, and the result form on match day shows it. Before the planned start, each team's captain and club team admins see their own team's line-up; from the planned start, both teams and the game leader see both.
- Restoring a soft-deleted club whose slug or club number was reused in the meantime.
- Sync finds a federation record that matches a soft-deleted club, player or team.
- An encounter whose competition has no province, or whose province changes between seasons.
- A job that is not safe to retry (it writes partial results); it must not be retried automatically.
- The frontend generates its GraphQL types from a running API; switching introspection off in production must not break that.

## Requirements *(mandatory)*

### Functional Requirements

**Access control (US1, US2)**

- **FR-001**: Every GraphQL mutation and every REST route that writes or returns non-public data MUST declare a policy: public, logged in, or one or more claims with their scope.
- **FR-002**: An automated test MUST fail when a mutation or such a route has no declared policy.
- **FR-001a** (amended 2026-12-22, BAD-486): Every GraphQL query and every field resolver MUST declare a policy the same way (public, logged in, or one or more claims with their scope). A read without a declaration MUST be refused, and the test of FR-002 MUST fail on it. Data that is public today and that the frontend shows stays public, declared as public; a read is only closed for callers no screen needs it for.
- **FR-003**: Policies MUST be enforced in one place, so a resolver cannot forget the check; the existing hand-written checks MUST move to declared policies.
- **FR-004**: Every permission string used in a policy MUST be grantable by a claim in the catalog; an automated test MUST check this. Permission strings MUST come from shared constants, not string literals.
- **FR-005**: Every mutation and REST route that is unchecked or only checks login today MUST get the policy that matches its effect, with tests for allowed and refused callers.
- **FR-006**: Claiming a player profile for a login MUST only succeed when the login's verified email matches the player's email. Otherwise it MUST create a request that the player's club or Badminton Vlaanderen approves. A login MUST NOT claim more than one profile.
- **FR-007**: Update mutations MUST NOT accept fields that change the record's scope (club, team, player, role link, recipient, confirmed status) unless the caller holds the required right for the new scope too. Update inputs MUST list the fields a caller may edit (picked from the model), instead of taking every model field and leaving some out.
- **FR-008**: Role management checks MUST follow Badminton Vlaanderen's answer in BAD-395. Locked roles MUST NOT be editable by club admins.

**Personal data (US3)**

- **FR-009**: Email, phone, birth date, login id, notification settings, push subscriptions, claims, roles and permissions MUST be protected on every type that carries player data, with the same visibility rules as today's `Player` type: the player, and the roles that need the data.
- **FR-010**: List filters MUST only allow filtering on non-protected fields, and list sizes MUST have a maximum.
- **FR-011**: Notification queries MUST only return the caller's notifications.
- **FR-012**: Reading a field MUST NOT create rows.
- **FR-013**: File downloads that contain personal data MUST require a policy.
- **FR-014**: In production, schema introspection MUST be off, request variables MUST NOT be sent to third parties, and allowed origins MUST be limited to Badman's frontends. *(2026-12-22: introspection stays on until the frontend builds from a committed schema, BAD-501; allowed origins come from `CORS_ORIGINS` and stay open until it is set, BAD-432.)*
- **FR-015**: Which enrollment data is public MUST follow Badminton Vlaanderen's answer in BAD-396.
- **FR-040**: A team's line-up for an encounter that has not been played MUST only be visible to the callers the line-up rule allows. This covers the saved line-up (complete or draft) and the planned players of games that have no result yet. One rule, checked in one place on the read side, MUST serve every read path. "Played" means the encounter has a result entered; "planned start" is the encounter's current date and time, so a moved encounter follows its new time. Until Badminton Vlaanderen answers (questions on BAD-485), the rule is:
  - Before the planned start: the team's captain and temporary captain, the players on the team's roster for the season, holders of `{clubId}_edit:team` or `{clubId}_enter:results` for the team's club, and holders of `change-any:encounter` or `edit-any:club`.
  - From the planned start: also the opposing team (the same roles for the other side) and the encounter's game leader.
  - Never: an anonymous caller.
  - Once a game has a result, its players are public. The saved line-up itself (with substitutes and captain) stays limited to the callers above.

**Authentication and errors (US4)**

- **FR-016**: The anonymous user MUST fail every permission check in every environment.
- **FR-017**: Token validation MUST select the signing key from the token, so key rotation needs no deploy.
- **FR-018**: A request with a token whose login is not linked to a player MUST NOT be treated as a player.
- **FR-019**: A failed permission check MUST return `PERMISSION_DENIED`; a missing or invalid login MUST return `UNAUTHENTICATED`. Both codes MUST be in the shared error-code registry.
- **FR-020**: Errors MUST pass through one formatter: classified errors keep their code and payload; anything else reaches the client as `INTERNAL_ERROR` with a generic message and is logged in full.
- **FR-021**: Errors that clients must react to MUST be classified errors with a code from the registry; plain errors MUST be replaced where they reach clients.

**Deletes (US5)**

- **FR-022**: Clubs, players, teams, locations and competition and tournament events MUST be soft deleted: hidden from normal queries, search and sync matching rules defined in the plan, and restorable by a global admin.
- **FR-023**: Deleting any record MUST NOT delete encounters, games, results, ranking points or audit entries that merely refer to it; such references MUST be kept or cleared. Foreign keys in the models and in production MUST match after the change.
- **FR-024**: Unique identifiers (slugs, club numbers, member ids) MUST stay unique among records that are not deleted, and sync MUST NOT create duplicates of soft-deleted records.
- **FR-025**: Only global admins MUST be able to restore records.

**Provinces (US6)**

- **FR-026**: Badman MUST know the provinces (the five Flemish provinces with Brussels as defined by Badminton Vlaanderen, plus Badminton Vlaanderen itself) and link every competition to one of them.
- **FR-027**: Roles MUST be linkable to a province, and claims in such a role MUST grant rights on every competition of that province, for every season, without yearly set-up.
- **FR-028**: The policies for competition actions MUST accept a global claim or the matching provincial claim for the competition's province. A competition without a province MUST only accept the global claim.
- **FR-029**: Which actions provinces get, who assigns provincial roles, and how delegation works MUST follow Badminton Vlaanderen's answers (questions in Linear).
- **FR-030**: Competitions that sync creates MUST get a province, or be listed for an admin to complete.

**Background jobs (US7)**

- **FR-031**: Every queue MUST have a default retry, backoff and retention policy; jobs that are not safe to retry MUST say so explicitly.
- **FR-032**: Every worker MUST report failed jobs to Sentry and keep them for admins for a set period.
- **FR-033**: The admin queue view MUST list failed jobs of every queue, and admins MUST be able to retry or discard them.
- **FR-034**: Code that queues a job MUST wait for the queue to accept it and report failure to the caller.

**Logging and audit (US8)**

- **FR-035**: Role changes, claim changes, deletes and restores MUST write an audit entry with who, what, when and the old and new value. Audit entries MUST survive deletion of the player who made them.
- **FR-036**: Every API request and every job MUST carry an id that appears in all its log lines and its Sentry events.
- **FR-037**: Sentry MUST NOT receive personal data beyond ids.
- **FR-038**: Production log level MUST default to info; library code MUST log through the shared logger.

**Code quality**

- **FR-039**: Production code MUST NOT use `any` (`as any`, `: any`, `any[]`); lint MUST enforce this for production files.

### Key Entities

- **Policy**: what an operation requires: public, logged in, or claims with a scope (global, club, team, competition, province). Declared once per operation.
- **Province**: one of the provinces Badminton Vlaanderen works with, or Badminton Vlaanderen itself. Competitions and roles link to it.
- **Role**: existing entity; can now also be linked to a province. Locked roles are protected.
- **Audit entry**: who did what to which record, when, with old and new value. Independent of the player's lifetime.
- **Soft-deleted record**: a club, player, team, location or event marked deleted, with when and by whom; hidden, restorable.
- **Profile claim request**: a pending request to link a login to a player profile, for cases the email does not settle.
- **Failed job**: a job that failed after its retries; kept for a set period, visible and retryable by admins.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: 100% of mutations and non-public REST routes have a declared policy, enforced by a test in CI.
- **SC-002**: 0 permission strings in the code that no claim can grant, enforced by a test in CI.
- **SC-003**: For every endpoint that was unchecked, login-only or open to scope changes, a test proves refused callers are refused.
- **SC-004**: An anonymous caller gets no protected personal field from any query, checked per type that carries player data.
- **SC-005**: Deleting a club, player, team, location or event on a copy of production removes 0 encounters, games, results or ranking points, and the record can be restored.
- **SC-006**: A provincial committee member can perform every action Badminton Vlaanderen grants provinces on their own province's competitions, and 0 actions on other competitions.
- **SC-007**: Every failed job in every queue produces a Sentry event and stays visible to admins for the retention period.
- **SC-008**: Every role change, delete and restore produces an audit entry; every API error in Sentry carries a request id.
- **SC-009**: 0 production uses of `any`.
- **SC-010**: The frontend keeps working: no public page breaks, and refused actions show a "not allowed" message instead of a login prompt.
- **SC-011**: For an encounter that has not been played, 0 callers outside the FR-040 rule get a line-up, checked per role before and after the planned start. Every read path that returns a saved line-up or game players is listed in a test and goes through the one check.

## Assumptions

- The frontend (separate repository) needs changes for `PERMISSION_DENIED`, the profile claim flow, restoring deleted records, provincial roles and fields that become protected. Those are tracked as frontend tickets next to the backend ones.
- Today's visibility rules on the `Player` type (the player and the roles that need the data) are the intended rules; this spec extends them to every type, it does not redesign them.
- Production settings (introspection, origins) can differ from staging and development; the frontend's type generation uses a non-production API. *(Corrected 2026-12-22: the frontend build generates its types from the API it is built against, so introspection stays on there until BAD-501.)*
- Soft-deleted records are kept indefinitely; purging old deleted records is not part of this spec.
- Retention for failed jobs defaults to 30 days unless the plan finds a reason to differ.
- Encounters, games, memberships and ranking rows are not soft deleted; they keep their current lifecycle, but no longer disappear because a related record is deleted.
- Migrations reach production through the shared migrate workflow, in transactions, and are written so they are safe on production's data (checked on the local copy first).

## Dependencies

- Badminton Vlaanderen's answers on provincial rights (questions to be added to Linear with the "Waiting on BV" label), BAD-395 and BAD-396.
- Badminton Vlaanderen's answer on who may see a line-up and from when (questions on BAD-485). BAD-485 adds the read-side check first; S4 reuses it.
- BAD-370 (removed claim) is merged into `feat/refactor` before the catalog test lands.
