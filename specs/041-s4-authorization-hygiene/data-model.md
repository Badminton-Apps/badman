# Data Model: Watertight Authorization, Provincial Rights and Code Hygiene

**Spec**: [spec.md](spec.md) | **Research**: [research.md](research.md)

Every change below is a migration in `database/migrations/` (transactional, except concurrent index builds, which use `createIndexConcurrently`), mirrored on the Sequelize model so `sync()` in tests matches production.

## New entities

### Province (`public."Provinces"`)

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid, PK | Used as `Role.linkId` for province roles |
| `code` | string, unique | ISO 3166-2: `BE-VLG` (Badminton Vlaanderen), `BE-VAN`, `BE-VBR`, `BE-VLI`, `BE-VOV`, `BE-VWV` |
| `name` | string | Display name |
| `delegatedToBv` | boolean, default false | C320 art. 3§3: the province delegated its competition to Badminton Vlaanderen |
| timestamps | | |

Seeded by migration with the six rows. Relations: has many `EventCompetition`, has many `Role` (`linkType = province`).

### ProfileClaimRequest (`personal."ProfileClaimRequests"`)

| Field | Type | Notes |
| --- | --- | --- |
| `id` | uuid, PK | |
| `sub` | string | Auth0 login that asks |
| `playerId` | uuid, FK → Players (SET NULL) | Profile asked for |
| `email` | string, nullable | Email Auth0 reported (for the approver) |
| `emailVerified` | boolean, default false | Whether Auth0 verified that email (for the approver) |
| `status` | enum `PENDING`, `APPROVED`, `REJECTED` | |
| `decidedById` | uuid, FK → Players (SET NULL), nullable | |
| `decidedAt` | date, nullable | |
| timestamps | | |

Rules: at most one `PENDING` request per `sub` (partial unique index `WHERE status = 'PENDING'`). Approving sets `Players.sub` and writes a `ProfileClaimDecided` audit entry.

## Changed entities

### EventCompetition

- `provinceId` uuid, FK → Provinces (RESTRICT), nullable. Filled from `state` (`BE-VLG` and the five provincial codes); events without a state stay null and appear in an admin list.
- `state` stays for now (read by exports); `provinceId` is the source for authorization.
- `deletedAt`, `deletedById` (soft delete).

### Role and Claim

- `SecurityType` and the database enums `enum_Roles_linkType` and `enum_Claims_type` get `province` (own migration, outside the transaction that uses the value).
- `Claim.type` in the model lists all six types, so it matches the database enum.
- `Role.locked` is enforced (no schema change).

### Player

- `sub`: no longer a GraphQL field; partial unique index `WHERE sub IS NOT NULL AND "deletedAt" IS NULL`.
- `deletedAt`, `deletedById` (soft delete). The unique indexes on slug and on first name, last name and member id become partial on `"deletedAt" IS NULL`.

### Club, Team, Location, EventCompetition, EventTournament

- `deletedAt`, `deletedById` (soft delete).
- The unique indexes on slug and on the natural keys become partial on `"deletedAt" IS NULL`: `Clubs` (name, `clubId`), `EventCompetitions` (name, season, type, `visualCode`), `EventTournaments` (name, `firstDay`, `visualCode`). Locations have no unique key.
- Teams keep only the slug index: no unique index on `link` + season, because the production copy has 13 pairs that appear twice, so that index cannot be built (BAD-475, T059).

### Logging (`system."Logs"`)

- `playerId` foreign key: `CASCADE` → `SET NULL`.
- New `LoggingAction` values: `RoleChanged`, `RoleMembersChanged`, `RoleDeleted`, `ClaimChanged`, `RecordDeleted`, `RecordRestored`, `ProfileClaimed`, `ProfileClaimDecided`, `ProfileUnlinked`.
- `playerId` is the actor. It is left empty when the actor deletes their own player record, so the entry does not point at the removed row.
- `meta` for these:

  | Field | Meaning |
  | --- | --- |
  | `entity` | Kind of record changed: one of a fixed list (`Club`, `ClubPlayerMembership`, `EventCompetition`, `EventTournament`, `Faq`, `Location`, `Player`, `ProfileClaimRequest`, `RankingGroup`, `RankingPlace`, `RankingPoint`, `RankingSystem`, `Role`, `Team`). |
  | `id` | Id of that record; for link rows, the id of the owning record. |
  | `actorId` | Who made the change, or `null` for system changes. Kept after the actor is removed. |
  | `before` | The values that changed or were removed, or `null` for a create. |
  | `after` | The new values, or `null` for a delete. |
  | `requestId` | Id of the request or job that made the change, or `null`. |

- Removing link rows (club memberships, team players, ranking group links, ranking points of sub-events) is recorded as `RecordDeleted` on the owning record with the link's keys in `before`. Removing a game's players while entering a result is part of the result and is not recorded here.

## Foreign key actions

| Column | → | Today | After |
| --- | --- | --- | --- |
| `EncounterCompetitions.enteredById`, `acceptedById`, `gameLeaderId` | Players | CASCADE | SET NULL |
| `Teams.captainId` | Players | CASCADE | SET NULL |
| `system."Logs".playerId` | Players | CASCADE | SET NULL |
| `Teams.prefferedLocationId`, `prefferedLocation2Id` | Locations | CASCADE | SET NULL |
| `EncounterCompetitions.locationId`, `originalLocationId` | Locations | CASCADE | SET NULL |
| `EncounterChangeDates.locationId` | Locations | CASCADE | SET NULL |
| `Games.courtId` | Courts | CASCADE | SET NULL |
| `Teams.clubId` | Clubs | CASCADE | RESTRICT |
| `EncounterCompetitions.homeTeamId`, `awayTeamId` | Teams | CASCADE | RESTRICT |

Constraint names differ between long-lived databases. The migration looks them up in `pg_constraint` by table and column instead of hard-coding them. A read-only check on the production copy confirms no orphan rows block the change.

## Unchanged on purpose

Game-player memberships, standings, memberships and ranking rows are not soft deleted. They keep their current lifecycle. The sub-events, draws, encounters, games and entries of a competition or tournament get a `deletedAt` only (BAD-506, 2026-12-23): removing the event hides them with the event's own `deletedAt`, so its games stop counting for the ranking and its encounters leave every list, as when the event was still hard deleted. Restoring the event shows the rows hidden at that moment again. The ranking points of those games are kept, and a period points calculation also calculates the games of removed events, so a remove or restore needs no recalculation. When a sync cannot restore a removed event because an active event has its key (rare, logged at error level), its tree stays hidden: the competition sync then fails on the unique keys of the sub-events or draws it tries to create again, and the tournament sync can leave new games under hidden draws. Every other `destroy()` of these rows (the sync, a team withdrawing) stays a hard delete through a before-destroy hook. The foreign key changes above stop encounters, teams, games, proposed dates and audit entries from disappearing when a player, location or court that they only refer to is removed.

The keys from these rows to their owner stay `CASCADE`. Until soft delete (BAD-475) lands, deleting a player (`removePlayer`) still deletes that player's game memberships, entries, club and team memberships and ranking rows, and deleting a team without encounters still deletes its entries and memberships. Soft delete stops that, because `remove*` no longer deletes the row (2026-12-22, BAD-472).

## State transitions

- **Soft-deletable record**: `active` → (`remove*`) → `deleted` → (`restore*`, global admin) → `active`. Sync finding a deleted record that the federation still has: `deleted` → `active`, with a `RecordRestored` audit entry.
- **ProfileClaimRequest**: `PENDING` → `APPROVED` (sets `Players.sub`) or `REJECTED`. It starts as `PENDING` only when the email doesn't match. When it does match, the profile is linked straight away without a request.
- **Failed job** (Bull, no table): `active` → `failed` (after the last attempt; Sentry event) → retried by an admin (`waiting`) or removed after 30 days.
