# Contract: GraphQL and REST Changes Visible to Clients

**Audience**: the frontend (separate repository) and anyone calling the API.
**Spec**: US1 to US8 | **Data model**: [data-model.md](../data-model.md)

Changes land per ticket on `feat/refactor`, so each one comes with a frontend ticket where it needs one. Error codes come from `packages/backend-graphql/src/utils/error-codes.ts`.

## Errors (all operations)

| Code | When | `extensions` |
| --- | --- | --- |
| `UNAUTHENTICATED` | No valid login, or the login isn't linked to a player (except `claimAccount`) | — |
| `PERMISSION_DENIED` | Logged in, but not allowed | `{ policy?: string }` (name of the first failing policy, for debugging; never claim values) |
| `NOT_FOUND` (new) | The record doesn't exist or is soft deleted | `{ entity: string, id: string }` |
| `HAS_HISTORY` (new, BAD-472) | A delete the database refuses: a club that still has teams, or a team that still has encounters (`removeClub`, `deleteTeam`, `deleteTeams`). Not returned since soft delete (BAD-475): these mutations no longer remove rows | `{ entity: "Club" \| "Team", id: string }`; for `deleteTeams`: `{ entity: "Team", clubId: string, season: number, teamIds: string[] }` (the teams of that club and season that play in an encounter) |
| `RESTORE_CONFLICT` (new, BAD-475) | `restore*`: an active record has taken a unique key of the deleted one (slug, club number and name, member id and name, login), or an active player has its member id or an active club its club number | `{ entity: string, id: string }` |
| `DELETED_RECORD_EXISTS` (new, BAD-475) | `createClub` with the club number of a deleted club, `createPlayer` with the member id of a deleted player; restore that record instead | `{ entity: "Club" \| "Player", id: string, field: "clubId" \| "memberId" }` (`id` of the deleted record) |
| `CLUB_HAS_ACTIVE_TEAMS` (new, BAD-475) | `removeClub` on a club that still has active (not deleted) teams, of any season; delete those first (`deleteTeam`, `deleteTeams`) | `{ activeTeamCount: number }` |
| `BAD_USER_INPUT` | Input refused, including scope fields a caller may not change and filters on protected fields | `{ field?: string }` |
| `INTERNAL_ERROR` | Unexpected failure | `{ requestId: string }` |

Refusals that used to reach clients as `INTERNAL_ERROR` with a raw message now carry a code (BAD-477): `syncEvent`, `syncDraw`, `syncSubEvent`, `createClub` (no name) and `createAssembly` (no encounter or team) answer `BAD_USER_INPUT`; enrollment validation answers `NOT_FOUND` for an unknown club, ranking system or player and `BAD_USER_INPUT` for a call without teams ("No teams found") or a team without type or id; line-up validation answers `NOT_FOUND` for an unknown team or ranking system, or (without an encounter) a team with no entry that season, while a stored team without season, club or type and an encounter whose draw has no sub-event stay `INTERNAL_ERROR`, as faults in our data; encounter-change validation answers `NOT_FOUND` for an unknown encounter. `POST /queue-job` with an unknown queue answers HTTP 400 `BAD_USER_INPUT` instead of 500. A missing primary ranking system stays `INTERNAL_ERROR`: that is a fault on our side.

When Auth0's signing keys cannot be fetched, a request with a token gets `INTERNAL_ERROR` (HTTP 503 on REST), not `UNAUTHENTICATED`, so clients do not log the user out for a problem on our side.

**Frontend:** today `UNAUTHENTICATED` sometimes means "not allowed". After US4 it always means "log in again", and `PERMISSION_DENIED` means "not allowed". The workaround in `lib/apollo/auth-error.ts` can go.

## Protected player fields

- **Which fields:** `email`, `phone`, `birthDate`, `setting` (including push subscriptions), `claims`, `roles`, `permissions`.
- **Who sees them:** the player themselves and the roles that need them. On every type that carries player data (`Player`, team roster, club members, game players, line-up validation), the field returns `null` for anyone else.
- **`sub`:** removed from the schema.

The frontend must handle `null` for these fields wherever it shows other players.

## Line-ups before the encounter

- **What:** the saved line-up of a team (complete or draft) and the players of games that have no result yet.
- **Who sees it:** the callers the line-up rule in spec FR-040 allows. Everyone else gets no line-up: the line-up list leaves out the line-ups they may not see, and a game without a result keeps its slots but returns no players.
- **Played games:** players of a game with a result stay public.

The frontend must handle an empty line-up and games without players for upcoming encounters. On match day the result form keeps working: before the planned start each team's captain and club team admins see their own team's line-up; from the planned start both teams and the game leader see both.

## List arguments

- **Filters:** `where` and `order` may not use protected fields. A filter that does returns `BAD_USER_INPUT` with the field name.
- **Size:** `take` is capped at 500 (configurable). A larger value is clamped, not refused.

## Notifications

`notifications` and `notification(id)` only return the caller's notifications. Another user's id returns `NOT_FOUND`.

## Profile claim (`claimAccount`)

| Situation | Result |
| --- | --- |
| Verified email matches the player's email (trimmed, case-insensitive) | Profile linked; returns `{ status: LINKED, player }` |
| No match, email not verified, or Auth0 does not answer | `ProfileClaimRequest` created; returns `{ status: PENDING, requestId }` |
| The login already has a profile | `BAD_USER_INPUT` (`field: "playerId"`) |
| The profile is already linked to another login | `BAD_USER_INPUT` |
| A pending request already exists for this login and profile | returns `{ status: PENDING, requestId }` of that request (idempotent, constitution principle III) |
| A pending request already exists for this login and another profile | `BAD_USER_INPUT` (`field: "playerId"`) |
| The profile doesn't exist | `NOT_FOUND` (`entity: "Player"`) |

`claimAccount(playerId: String!)` now returns `ProfileClaimResult { status: ProfileClaimStatus!, player: Player, requestId: ID }` instead of `Player`. It needs a valid login but no linked player. Linking a profile closes the pending requests that can no longer be approved: the login's other requests and other logins' requests for that profile.

New operations:

- `profileClaimRequests(status)`: the requests the caller may decide on (global admins: all; club admins: requests for players with a confirmed membership in their club that runs today).
- `decideProfileClaimRequest(id, approve: Boolean!)`: approves (links the profile) or rejects the request; same callers as the list. The request keeps who decided and when; BAD-473 adds the audit entry. A request that was already decided, whose profile no longer exists, or whose login got a profile in the meantime returns `BAD_USER_INPUT`.
- `ProfileClaimRequest { id, player, playerId, email, emailVerified, status, decidedById, decidedAt, createdAt, updatedAt }`: `email` is the one Auth0 reported and `emailVerified` whether Auth0 verified it, for the approver.

## Updates that change scope

Update inputs list the fields an update may change (BAD-469). A field that the frontend sends back with every save stays in the input, and is checked only when its value differs from the stored one, so existing forms keep working.

- **Fields removed from update inputs** (sending them returns a schema validation error):
  - `ClubPlayerMembershipUpdateInput`: `playerId`, `active`;
  - `CommentUpdateInput`: everything except `id` and `message`;
  - `LocationUpdateInput`: `clubId`;
  - `NotificationUpdateInput`: everything except `id` and `read`;
  - `RoleUpdateInput`: `linkId`, `linkType`;
  - `TeamUpdateInput`: `link`.
- **Fields checked when they change** (a refusal is `BAD_USER_INPUT` with `field`; where noted, the change is accepted with a side effect instead):
  - membership `clubId`: only `edit-any:club`; a move drops the confirmation unless the caller holds `change:transfer`;
  - membership `confirmed`: only `change:transfer`;
  - membership `start`/`end`: a confirmed membership that is made to run longer (earlier start, later or removed end) loses its confirmation unless the caller holds `change:transfer`; an omitted `start` is no longer filled in;
  - team `clubId`: only `edit-any:club`; the club must exist (`CLUB_NOT_FOUND`); a captain or preferred location sent back unchanged that does not belong to the new club is dropped;
  - team `captainId`: the player needs a confirmed membership of the team's club that has not ended (it may start later, for next season);
  - team `prefferedLocationId` / `prefferedLocation2Id`, and `addLocationFromTeam`: the location must belong to the team's club;
  - role `locked`: only `edit:claims`;
  - availability `locationId`: another location of the same club only;
  - `updateGame`: the game must belong to the encounter in `linkId` (`field: "gameId"`);
  - player `sub`: the stored value or the `N/A` placeholder is ignored; clearing it unlinks the login (`edit-any:player`); any other value is refused, because a login is linked through `claimAccount`. `createPlayer` refuses a login.
- **Creating teams** (`createTeam`, `createTeams`, `submitEnrollment`; BAD-482) applies the same rules to the values sent, refused with `BAD_USER_INPUT` and `field`. `createTeams` and `submitEnrollment` add `inputIndex`, the team's position in the input:
  - `captainId`: a confirmed membership of the club that runs into the team's season. It may start later, and must not end before the later of today and midday on 1 July of the season, so a membership ending on 30 June does not count for next season's team. `updateTeam` and `setTeamCaptain` check a new captain the same way;
  - `prefferedLocationId` / `prefferedLocation2Id` (`preferredLocationId` in `submitEnrollment`): a location of the club;
  - `link`: the club's own team with the link in that season is matched first. `createTeam` returns it with `alreadyExisted: true`, and `submitEnrollment` updates it, so a team moved to the club keeps working. Otherwise, another club's team with the link in the same season is refused for everyone, and the most recent earlier team with the link must be the club's; `edit-any:club` may continue another club's link (a club merger);
  - for a team that already exists, `submitEnrollment` checks only a captain or location that changes.
- **Other behaviour changes:**
  - `RoleUpdateInput.claims` is now optional; without it the role keeps its claims;
  - `updatePlayer` needs `edit-any:player`; the per-player permission it also accepted could never match.
- **New operations**, each with its own policy:
  - `moveTeamToClub(teamId, clubId): Team`: `edit-any:club`; drops a captain or preferred location that does not belong to the new club;
  - `setTeamCaptain(teamId, playerId): Team`: club admin of the team's club or `edit-any:club`, and the player must be a member as above;
  - `confirmClubPlayerMembership(id): Boolean`: `change:transfer`;
  - `relinkRole(roleId, linkId): Role`: `edit:claims`; the link type stays, and `linkId` must be an existing entity of that type.
- **Create inputs** are unchanged, except that `createRole` with `locked: true` needs `edit:claims` (`BAD_USER_INPUT`, `field: "locked"`).

## Locked roles

A locked role is a predefined system role (BAD-471).

- `updateRole` and `deleteRole` on a locked role need `edit:claims`; other callers get `PERMISSION_DENIED`.
- `addPlayerToRole` works as before.
- `removePlayerFromRole` may not remove the last member of a locked role unless the caller holds `edit:claims`: `BAD_USER_INPUT`, `field: "playerId"`. Removing a player who is not a member does nothing and returns `true`.

## Soft delete and restore

- **Before soft delete (BAD-472):** deleting a player, location or court keeps the encounters, teams, games, proposed dates and audit entries that refer to it; the reference is cleared. A club with teams, or a team with encounters, cannot be deleted: `HAS_HISTORY`.
- **`remove*` mutations** (club, player, team, location, competition event, tournament event): they mark the record as deleted. They keep their names and return types. Normal queries no longer return deleted records. `deleteTeam(s)` also work for a team with encounters (BAD-475); a team without encounters has its entries removed as well (it is withdrawn, as before), each recorded as `RecordDeleted` on the team with the entry's keys in `before`, while a team with encounters keeps them as history. Restoring a team does not bring removed entries back. `removeClub` refuses a club that still has active teams: `CLUB_HAS_ACTIVE_TEAMS`. Removing an event no longer removes its sub-events, draws, encounters, games and entries, so its games keep counting in the rankings.
- **New, global only:** `restoreClub(id)`, `restorePlayer(id)`, `restoreTeam(id)`, `restoreLocation(id)`, `restoreEventCompetition(id)`, `restoreEventTournament(id)`, and `deletedRecords(entity, take, skip)` to list deleted records.
  - Each `restore*` needs the global claim that deletes that type for any club: `remove:club`, `delete:player`, `edit-any:club` (team, location), `delete:competition`, `delete-any:tournament`. `deletedRecords` needs the claim of the type it lists (any of them passes the first check; another type answers `PERMISSION_DENIED`).
  - `restore*` returns the restored record; `NOT_FOUND` when no deleted record has the id, `RESTORE_CONFLICT` when its key was taken or an active record has its member id or club number. Each restore writes a `RecordRestored` audit entry.
  - `deletedRecords(entity: DeletedRecordEntity!, take: Int, skip: Int): PagedDeletedRecord` with `rows { entity id name detail deletedAt deletedById }`, most recently deleted first. `take` defaults to 50, at most 100. `detail` is the member id, club number or season.
- **Linked records stay:** encounters, games and results that point to a deleted record are kept.
- **History still shows deleted records (BAD-475):** a field that leads from history to its parent or member returns the deleted record, not null: an encounter's `home`, `away`, `location`, `gameLeader` and captains, an entry's `team` and `players`, a game's `players`, a sub-event's `eventCompetition` / `eventTournament`, a location's `club`, a membership's `club` and `player`, a ranking place's or point's `player`, and a team's `club`, `captain` and `locations`. Root queries, lookups by id or slug, and lists of children (a club's `teams`, a team's `players`, a player's `teams` and `clubs`) hide deleted records. A deleted player keeps their level in the ranking points of the games they played.
- **Sync:** a sync that finds a deleted record the federation still has (by member id, club number, event code, or the club's team of that season) restores it, with a `RecordRestored` entry without actor, instead of creating a duplicate.
- **Creating by hand:** `createClub` and `createPlayer` refuse the federation key of a deleted record with `DELETED_RECORD_EXISTS`.

## Provinces

- New type `Province { id, code, name, delegatedToBv }` and query `provinces`.
- `EventCompetition.province`, with `provinceId` in the update input (global only).
- Roles accept `linkType: province` with `linkId` = the province id. Role queries and mutations treat them like club roles.

Which claims a provincial role can hold follows Badminton Vlaanderen's answers.

## Queues (admin)

The queue admin queries list every queue, including points and places. Failed jobs carry `failedReason`, `attemptsMade` and `requestId`.

- `QueueJob.data` holds only the ids in the job's data (keys like `id`, `encounterId`, `eventCode`); `QueueJob.requestId` is `<queue>:<job id>`.
- New mutation `removeQueueJob(queue, id): QueueJob` discards a failed job, with the same permission as `retryQueueJob`. It returns the job with `state: "removed"`. Errors: `QUEUE_JOB_NOT_FOUND` (`jobId`, `queue`) when the job is gone, `INVALID_STATE` (`jobId`, `queue`, and `state` when known) when the job is not failed or a worker took it in the meantime.

## Production behaviour

- **Introspection:** controlled by `GRAPHQL_INTROSPECTION`, on by default. It stays on until the frontend builds from a committed schema (BAD-501), because the frontend build generates its types from the API it is built against.
- **CORS:** allowed origins come from `CORS_ORIGINS`. While it is unset every origin is allowed; each environment sets it (BAD-432).
- **Errors:** no stack traces in responses on staging and production; request variables are never sent to usage reporting. Every `INTERNAL_ERROR` carries its `requestId`. On staging and production one that is not a deliberate `HttpException` carries the message "Something went wrong", with the real message only in the logs and Sentry; a 5xx `HttpException` keeps the message the code chose (BAD-477).
- **Query size (BAD-487):** a query deeper than `GRAPHQL_MAX_DEPTH` (default 12) or costlier than `GRAPHQL_MAX_COST` (default 400,000) is refused with `QUERY_TOO_COMPLEX` (contracts/authorization.md). Depth counts field levels, leaves included (`{ club { id } }` is 2). Cost estimates the objects a query may load: a scalar costs nothing, an object 1 plus its fields, a list its page size times one item. Without `take`, a list on the root type or a paged result (`{ count, rows }`) counts `LIST_MAX_TAKE` rows, since it returns every row; a nested list counts 10. `__typename` is free; `__schema` and `__type` count for cost and have their own depth limit of 20. The frontend's costliest query is the encounter list without `take` (about 182,000); its deepest is 8 levels.
- **Rate limit (BAD-487):** `RATE_LIMIT_MAX` requests (default 300) per `RATE_LIMIT_WINDOW_MS` (default one minute) per caller, over GraphQL and REST together. `RATE_LIMIT_MODE` decides what happens over the limit: `log` (the default) logs a warning with the caller type and route kind only, `enforce` answers 429 `RATE_LIMITED`, `off` does not count. A caller is a login when the request carries a valid token, otherwise the client IP as the proxy in front of the API reports it (`TRUST_PROXY_HOPS`, default 1 on staging and production). The frontend server's server-side requests without a login all come from its IP: with the shared key from `RATE_LIMIT_FRONTEND_KEY` in the `x-badman-frontend-key` header they count in their own bucket of `RATE_LIMIT_FRONTEND_MAX` (default 3,000). Health checks, the CP export callback and CORS preflights are not counted. The counts live in each API process.
