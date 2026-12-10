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
| `BAD_USER_INPUT` | Input refused, including scope fields a caller may not change and filters on protected fields | `{ field?: string }` |
| `INTERNAL_ERROR` | Unexpected failure | `{ requestId: string }` |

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

- **Fields no longer accepted:** update inputs drop the fields that move a record to another scope. Sending them returns a schema validation error.
- **Club, captain and links:** dedicated operations with their own policy:
  - `moveTeamToClub(teamId, clubId)`: global only;
  - `setTeamCaptain(teamId, playerId)`: club admin of the team's club, and the player must be a member;
  - `confirmClubPlayerMembership(id)`: requires `change:transfer`;
  - `relinkRole(roleId, linkId)`: requires `edit:claims`.
- **Exact field lists per input:** in each ticket's PR.

## Soft delete and restore

- **`remove*` mutations** (club, player, team, location, competition event, tournament event): they mark the record as deleted. They keep their names and return types. Normal queries no longer return deleted records.
- **New, global only:** `restoreClub(id)`, `restorePlayer(id)`, `restoreTeam(id)`, `restoreLocation(id)`, `restoreEventCompetition(id)`, `restoreEventTournament(id)`, and `deletedRecords(entity, take, skip)` to list deleted records.
- **Linked records stay:** encounters, games and results that point to a deleted record are kept.

## Provinces

- New type `Province { id, code, name, delegatedToBv }` and query `provinces`.
- `EventCompetition.province`, with `provinceId` in the update input (global only).
- Roles accept `linkType: province` with `linkId` = the province id. Role queries and mutations treat them like club roles.

Which claims a provincial role can hold follows Badminton Vlaanderen's answers.

## Queues (admin)

The queue admin queries list every queue, including points and places. Failed jobs carry `failedReason`, `attemptsMade` and `requestId`.

## Production behaviour

- **Introspection:** off in production. Code generation uses a local or staging API.
- **CORS:** allowed origins come from configuration.
