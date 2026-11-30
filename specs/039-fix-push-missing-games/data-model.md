# Data Model: Complete Result Pushes to Toernooi.nl

No schema change and no migration. This feature changes how existing data is read and written.

## Existing entities used

### EncounterCompetition (`event.EncounterCompetitions`)

| Field | Use in this feature |
| --- | --- |
| `visualCode` | Toernooi.nl match number; identifies the form to open. |
| `finished`, `enteredOn` | Preconditions for a push (unchanged). |
| `scoresSyncedAt` | Set when a push saved or found the result already complete. Stays null when a push fails or is skipped. Cleared by the repair script for the reviewed list. |
| `gameLeaderId` | New: grants the right to save both teams' assemblies (R7), within the period below. |
| `date` | Planned start. The game leader's assembly and temp-captain rights run from `date` until `date` + 36 hours. |
| `homeTeamId`, `awayTeamId`, `tempHomeCaptainId`, `tempAwayCaptainId` | Unchanged. |

### Game (`event.Games`, `linkType = 'competition'`)

| Field | Use in this feature |
| --- | --- |
| `order` | 1–8. **Now the only input for choosing the form row** (R1). Must be unique within the encounter. |
| `gameType` | Informational; row kind comes from the header of the order. |
| `set1Team1` … `set3Team2`, `winner` | Decide whether the game is played (R2); entered on the form; compared with existing rows (R4). |
| `visualCode` | Toernooi.nl row match id; written when the game is entered or found already present. A played game without it in a synced encounter marks an incomplete push (R5). |
| players via `GamePlayerMemberships (team, player)` | Entered on the form; `Player.memberId` required for every player of a played game. |

Validation added (in the worker, not the database):
- every played game has an `order` in 1–8 that is unique within the encounter;
- every player of a played game has a `memberId`.

A violation fails the push with `GAME_NOT_ENTERED` before saving.

### Assembly (`personal.Assemblies`)

No longer read by the push. Still written by `createAssembly`; the encounter's game leader is added to those allowed to write it (R7).

### Logging (`system.Logs`)

`action = ResultPushed`, `meta`:

| Key | Type | Change |
| --- | --- | --- |
| `encounterId`, `visualCode`, `jobId`, `attempt` | as today | unchanged |
| `games` | array of `{ order, gameType, winner, sets }` | **changed**: only the games entered in this push |
| `alreadyPresent` | array of `{ order, row }` | **new**: Badman games found on their own row on Toernooi.nl before the push, with that row's header |
| `mode` | `fresh` \| `completed` \| `already_complete` | **new** |

`action = ResultPushSkipped`: unchanged (`reason: result_present | season_closed`, `existing`).

## In-memory types (worker)

### ExistingMatchRow (extended)

```text
matchId        Toernooi.nl row match id
header         row header text (e.g. HD3)
players        selected option values (as today)
playerLabels   NEW: selected option texts, containing the member id
sets           set inputs
winner         winner select value
```

### ExistingResultClassification (new)

```text
kind: "empty" | "team_result_only" | "matches_badman" | "conflict"
present:   [{ game, row }]      Badman games found equal on their own row (matches_badman)
missing:   [game]               played Badman games whose own row is empty (matches_badman)
conflict:  row                  first filled row that differs from the game of its order (conflict)
```

State handling:

```text
empty            → clearFields → enter all played games → save → ResultPushed(mode=fresh)
team_result_only → ResultPushSkipped(result_present), discard
conflict         → ResultPushSkipped(result_present), discard
matches_badman, missing = [] → set scoresSyncedAt → ResultPushed(mode=already_complete), no save
matches_badman, missing ≠ [] → enter each missing game on its own row → save → ResultPushed(mode=completed)
```

### Repair list entry (script output/input)

```text
encounterId, eventVisualCode, matchVisualCode, date, missingOrders[], previousScoresSyncedAt
outcome (after apply): completed | already_complete | skipped(reason) | failed(reason)
```
