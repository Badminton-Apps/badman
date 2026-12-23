# Result entry rules

Who may enter and correct a competition result in Badman, and the error a client gets when the window has closed. Source: Badminton Vlaanderen regulations, <https://badminton.vlaanderen/reglementen/>.

## Rule

From C320 art. 62 (Competitiereglement Vlaamse en Provinciale competitie), confirmed by the competition lead on 2026-10-29:

- The game leader enters the result and may correct it until **36 hours after the encounter's planned start** (`EncounterCompetition.date`).
- After that, only the sports commission (`change-any:encounter`) may change it.
- The away club has no right to enter results.
- An encounter without a date has no deadline.

Badman never changes a result that is already on toernooi.nl, and never pushes when the season is closed (season `n` stays open until 1 July `n+1`). It only adds games to a result that is, row by row, its own; see [Pushing to toernooi.nl](#pushing-to-toernooinl).

## Pushing to toernooi.nl

The `EnterScores` job (worker-sync) reads the result form before it types anything. Each game belongs on one row: the row whose header matches its game number (`Game.order`) for the team type, e.g. order 3 of a men's encounter on `HD3`. A row counts as filled when it has a player, a set score or a winner.

| On toernooi.nl | What Badman does | `scoresSyncedAt` | Audit (`system.Logs`) |
| --- | --- | --- | --- |
| No filled row and no team result | Clears the form, enters every played game on its own row, the game leader, shuttle and hours, and saves | set | `ResultPushed`, `mode: fresh` |
| Every filled row equals the Badman game of that row, some played games missing | Enters only the missing games, each on its own empty row, and saves. Clears nothing; existing rows and the header fields (game leader, shuttle, hours) are left as they are | set | `ResultPushed`, `mode: completed` |
| Every played game already on its own row and equal | Types and saves nothing | set | `ResultPushed`, `mode: already_complete` |
| Any filled row differs from the Badman game of that row, belongs to a game Badman has not played, or a Badman game sits on another row than its own | Changes nothing; the job fails with `[RESULT_ALREADY_PRESENT]` and is not retried | unchanged | `ResultPushSkipped`, `reason: result_present` |
| A team result only (no filled game rows), e.g. a forfeit | Same as the row above | unchanged | `ResultPushSkipped`, `reason: result_present` |

A filled row equals a Badman game when all of these hold:

- the players on each side are the same members as in Badman (compared by member id, read from the selected player's name on the form; the order within a pair does not matter). A selected player whose name does not show exactly one of Badman's member ids for that side makes the row different;
- set scores 1 to 3 are identical; an empty set on the form equals an empty or 0-0 set in Badman;
- only when neither the row nor the Badman game has a set score (walkover-type result): the winner is the same.

Comparison is strictly row by row. A game on another row than its own is a difference, even if it is otherwise identical; such encounters are completed by hand.

For games found already present, Badman stores the row's match id in `Game.visualCode`, as it does for games it enters.

`ResultPushed` meta:

| Key | Content |
| --- | --- |
| `mode` | `fresh`, `completed` or `already_complete` |
| `games` | Only the games entered by this push: `{ order, gameType, winner, sets }` |
| `alreadyPresent` | Badman games found on their own row before the push: `{ order, row }` (row header) |

The full result of a push is `games` plus `alreadyPresent`. Code: `apps/worker/sync/src/app/processors/enter-scores/` (`enter-scores.processor.ts`, `pupeteer/classifyExistingResult.ts`).

## Score checks

From C800 art. 7 (set and match scoring) and Badminton Vlaanderen's answers S4-V13b and S4-V13c. `createGame` and `updateGame` refuse a game whose score is not possible, for every user, the sports commission included. Nothing is written when a game is refused.

Per set:

- 0-0 is a set that was not played.
- The higher score is 21 to 30.
- 21 only with the other side at 19 or less (21-19 yes, 21-20 no).
- 22 to 29 only with exactly 2 points difference (22-20 yes, 23-20 no).
- 30 only with the other side at 28 or 29 (30-29 yes, 30-27 no).

Per game:

- A game with exactly one played set is refused.
- A third set after one side won sets 1 and 2 is refused.
- One set each without a third set is refused: the match has no winner. A stopped match uses winner code `12`.
- A later set without the earlier one (e.g. set 2 played, set 1 0-0) is refused.
- The winner follows from the sets. When the client sends winner `0` or `null`, or leaves it out in `createGame`, the winner the sets decide is stored. In `updateGame` a winner left out keeps the stored one (see below). A winner `1` or `2` that differs from the sets is refused, also when nothing was played.
- A game with all sets 0-0 and no winner (not played yet) is fine.

The checks are skipped, except that no set score may be below 0 or above 30, when the winner is a special code: `4`/`5` forfeit, `6`/`7` player absent, `10` no players present, `12` game stopped (retirement), `106`/`107` disqualified (`WINNER_STATUS` in `packages/backend-database/src/models/event/game.model.ts`). The same applies to a game whose `status` is not `NORMAL` (walkover, retirement, disqualified, no match): `createGame` stores the status it gets, `updateGame` uses the stored status.

In `updateGame`, a field left out keeps its stored value, so the game is checked as it will be stored.

Results that the sync reads from toernooi.nl are not checked: toernooi.nl is the official record.

Code: `packages/backend-graphql/src/resolvers/game/game-score.ts`.

## Who may call what

| Mutation | Always | Before `date` | From `date` until `date + 36h` | Otherwise |
| --- | --- | --- | --- | --- |
| `updateEncounterCompetition` | `change-any:encounter` | game leader, home club (`{homeClubId}_enter:results`) | game leader, home club (`{homeClubId}_enter:results`); the game leader may not set `finished` back to `false` once the encounter is finished | `UnauthorizedException`; a game leader or home club after the deadline gets `RESULT_EDIT_WINDOW_CLOSED`; a game leader reopening a finished encounter gets `ENCOUNTER_FINISHED` |
| `createGame`, `updateGame` | `change-any:encounter` | game leader | game leader; once the encounter is finished only scores and winner, not the players | `NotFoundException("You are not the game leader")`; the game leader after the deadline gets `RESULT_EDIT_WINDOW_CLOSED`; a game leader changing players of a finished encounter gets `ENCOUNTER_FINISHED` |
| `createAssembly` | `change-any:encounter`, `edit-any:club` | Team captain, temporary captain for the encounter, `{clubId}_edit:team`, `{clubId}_enter:results` | game leader, for the home and the away team, until the encounter is marked `finished` | `UnauthorizedException`; a captain or club admin from `date` gets `ENCOUNTER_STARTED`; a game leader before `date` gets `ENCOUNTER_NOT_STARTED`, once `finished` `ENCOUNTER_FINISHED`, after the deadline `RESULT_EDIT_WINDOW_CLOSED` |
| `updateTempTeamCaptain` | `change-any:encounter` | Team captain, temporary captain, `{clubId}_enter:results` for that side | game leader, for either side, until the encounter is marked `finished` | `UnauthorizedException`; a captain or club admin from `date` gets `ENCOUNTER_STARTED`; a game leader before `date` gets `ENCOUNTER_NOT_STARTED`, once `finished` `ENCOUNTER_FINISHED`, after the deadline `RESULT_EDIT_WINDOW_CLOSED` |

The line-up and the temporary captains follow C320 art. 75§3 and Badminton Vlaanderen's answer S4-V2: the team saves its line-up before the planned start (`EncounterCompetition.date`); from the start only the game leader changes it, within the game leader's period. The start itself counts as started. Badminton Vlaanderen staff (`change-any:encounter`, `edit-any:club` for the line-up) keep their right at any time. A captain or club admin who is also the game leader keeps the game leader's period. An encounter without a date has no start: captains and club admins may save, and the game leader's period never opens (`ENCOUNTER_NOT_STARTED` with `startsAt: null`).

Who may enter or correct the result (`createGame`, `updateGame`, the result part of `updateEncounterCompetition`) does not depend on the start; that is C320 art. 62, see [Rule](#rule).

`updateEncounterCompetition` also accepts `tempHomeCaptainId` / `tempAwayCaptainId`. When either is sent, the same per-side check as `updateTempTeamCaptain` applies: encounter admin; that side's club `enter:results`, that team's captain or temporary captain before `date`; or the game leader from `date` until the encounter is finished (at most `date + 36h`).

### After the encounter is finished

Badminton Vlaanderen does not allow the game leader to change who played after the encounter: errors are corrected by the federation, and changing names afterwards would open the door to fraud (Jeroen Casier, December 2026). Once the encounter is marked `finished`, the game leader can no longer:

- save a line-up or set a temporary captain (`createAssembly`, `updateTempTeamCaptain`, temporary captains in `updateEncounterCompetition`);
- change the players of a game (`updateGame` with a different set of players, side or slot; `createGame` with players);
- set `finished` back to `false` (`updateEncounterCompetition`).

All three fail with `ENCOUNTER_FINISHED`. Until the 36-hour deadline the game leader can still correct scores and winners. Corrections of players after the finish are made by an encounter admin (`change-any:encounter`, no time limit). The home club's result enterers (`{homeClubId}_enter:results`) can reopen the encounter within 36 hours; they cannot edit games themselves.

The checks use the stored `finished` value, so the `updateEncounterCompetition` call that marks the encounter finished is still accepted, including temporary captains sent with it.

Code:

- `packages/backend-graphql/src/resolvers/event/competition/result-edit-window.ts`
- `packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts` (`updateEncounterCompetition`, `updateTempTeamCaptain`)
- `packages/backend-graphql/src/resolvers/event/competition/assembly.resolver.ts` (`createAssembly`)
- `packages/backend-graphql/src/resolvers/game/game.resolver.ts` (`createGame`, `updateGame`)

## The line-up from the start

Badman keeps each team's line-up as it was at the planned start apart from the changes made after it, like the paper line-ups and the encounter sheet (C320 art. 75§3, 76§1; Badminton Vlaanderen, S4-V2, BAD-494). The first `createAssembly` call from `date` onwards, by whoever may still make it (game leader or staff), copies the saved line-up before applying the change. Later changes leave the copy alone. On `Assembly`:

| Field | Meaning |
| --- | --- |
| `assembly`, `captainId` | The current line-up, with the changes made after the start |
| `startAssembly`, `startCaptainId` | The line-up and captain at the start. Set by the first change after the start |
| `changedAfterStartAt` | When the first change after the start was saved. `null`: not changed since the start, so `assembly` is still the line-up from the start |
| `rankingDate` | The date (`yyyy-MM-dd`) whose ranking orders the line-up from the start: the playing date the line-up was last checked against before the start. Saves before the start follow a moved encounter; changes after the start keep it, also when the encounter is moved later. Once the encounter has started, the line-up check orders the players by the ranking on this date (BAD-456, see [`season-dates.md`](season-dates.md)). `null` for an encounter without a date and for line-ups not saved since this field was added |

A line-up first saved after the start has `changedAfterStartAt` set and `startAssembly` `null`: no line-up existed at the start. The new fields follow the same visibility as the line-up itself ([`lineup-visibility-rules.md`](lineup-visibility-rules.md)).

Code: `packages/backend-graphql/src/resolvers/event/competition/assembly.resolver.ts` (`createAssembly`).

## Error codes

| Code | When | `extensions` |
| --- | --- | --- |
| `RESULT_EDIT_WINDOW_CLOSED` | A game leader or home club changes the result more than 36 hours after the planned start | `{ code, encounterId: string, deadline: string (ISO 8601) }` |

Clients should tell the user to contact the sports commission.

`RESULT_EDIT_WINDOW_CLOSED` is also returned to a game leader who saves an assembly or sets a temporary captain more than 36 hours after the planned start (same payload).

| Code | When | `extensions` |
| --- | --- | --- |
| `ENCOUNTER_NOT_STARTED` | A game leader saves an assembly or sets a temporary captain before the planned start, or the encounter has no date | `{ code, encounterId: string, startsAt: string (ISO 8601) or null }` |
| `ENCOUNTER_FINISHED` | After the encounter was marked finished, a game leader saves an assembly, sets a temporary captain, changes the players of a game, or sets `finished` back to `false` | `{ code, encounterId: string }` |

| Code | When | `extensions` |
| --- | --- | --- |
| `ENCOUNTER_STARTED` | A team captain, temporary captain or club admin saves an assembly or sets a temporary captain from the planned start on | `{ code, encounterId: string, startsAt: string (ISO 8601) }` |

Clients should tell the user to ask the game leader.

| Code | When | `extensions` |
| --- | --- | --- |
| `VALIDATION_FAILED` | `createGame` or `updateGame` with a score that is not possible, see [Score checks](#score-checks) | `{ code, issue: "game-score", errors: { reason: string, set?: 1 \| 2 \| 3 }[] }` |

Reasons: `set-score` (the set's score is not possible), `set-missing` (a later set is played but this one is not), `single-set` (only one set played), `third-set-after-two-nil` (set 3 after one side won sets 1 and 2), `match-undecided` (one set each and no third set), `winner-mismatch` (the winner differs from the sets). `set` names the set for the first three.
