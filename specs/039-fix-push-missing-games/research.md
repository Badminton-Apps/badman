# Research: Complete Result Pushes to Toernooi.nl

**Date**: 2026-11-30 | **Spec**: [spec.md](./spec.md) | **Bug assessment**: [assessment.md](../../.specify/bugs/encounter-push-missing-games/assessment.md)

All code references are to `main` at `df214cf7d` (v7.2.0). Production figures come from read-only queries on 2026-11-30, season 2026 (finished encounters with `scoresSyncedAt` set, dated from 1 September).

## R1 — How to decide which form row a game belongs on

**Decision**: Map `game.order` (1–8) → assembly position via `ASSEMBLY_POSITION_ORDER[teamType][order - 1]` (`packages/utils/src/lib/assembly-positions.ts`) → form header via `getHeaderForAssemblyPosition` (`pupeteer/assemblyPositions.ts`) → row found by header text (existing `findGameRowByAssemblyPosition`). The players of a game no longer take part in choosing the row.

**Rationale**:
- `game.order` is clean in production: every pushed encounter has exactly orders 1–8, no duplicates, no nulls, no values out of range (1 567 encounters: 212 F, 755 M, 600 MX).
- Order already equals the row the current matcher picks whenever the line-up is in step: for encounters pushed in full, the Toernooi.nl row of each game (from `visualCode`) follows the order in 208/208 F and 731/731 M encounters, and in 509/587 MX encounters; the other 78 MX encounters all belong to one event whose match ids for rows 4 and 5 are swapped (see the rejected alternative below), so they follow the order by header as well.
- The games are created with `order = index + 1` over the same `ASSEMBLY_POSITION_ORDER` (`encounter-games-generation.service.ts:94`), so order and position are the same thing by construction.

**Alternatives considered**:
- *Keep matching on players, add order as fallback.* Rejected: two mapping rules can disagree (see R4), and the player match is exactly what fails when a line-up is stale.
- *Map by the numeric Toernooi.nl match id sequence.* Rejected: in one mixed event 78 encounters have the match ids of rows 4 and 5 swapped relative to header order. Header text is reliable; id sequence is not.

**Checked 2026-11-30 (T002)**: `matchGamesToAssembly` has no caller outside `enter-scores/pupeteer/`; it can be deleted with its tests.

## R2 — What counts as a "played" game

**Decision**: A game is played when `winner > 0` or at least one set has both scores non-null and not 0–0. Unplayed games are skipped and do not fail the push.

**Rationale**: Matches what `enterGames` already enters (sets only when both non-null and not 0–0; `enterWinner` for `winner > 2`, i.e. walkover/retired codes). An encounter can legitimately be finished with fewer than 8 played games.

**Alternatives considered**: Require all 8 games. Rejected: the spec treats an unplayed game as valid (edge cases), and the current push already accepts it. Not measured: how many encounters legitimately finish with fewer than 8 played games.

## R3 — Failing before save when a played game cannot be entered

**Decision**: `enterGames` returns the list of games it entered and throws `EnterScoresError` with a new code `GAME_NOT_ENTERED` when a played game cannot be entered completely. Causes, each named in the message with game order and reason, are those found in the data before the form is touched: no order, duplicate order, no header for the order/team type, a player without `memberId`, a side without players. A row that is missing or not empty on the form, or a player that cannot be selected, can be transient and stays a retryable `ENTER_GAMES` failure with the same message body (changed after code review: discarding those would leave a healthy encounter unsynced after one bad page load). The throw happens in the `enter_games` step, before `save`, so nothing is persisted on Toernooi.nl and `scoresSyncedAt` stays null.

**Rationale**: Today these cases are a `continue` or `abandonGame` followed by a successful save (`enterGames.ts:206-216`, `287-300`). No new notification path is needed (spec FR-005a): the existing dev mail from `handleFailure` is reused. The retry policy is changed for this code only. A `GAME_NOT_ENTERED` failure is deterministic until someone corrects the data, and the cron re-requests failed jobs on every run; a job past its attempts counts each of those as final and would mail again each time. Therefore the job is discarded on first failure (one mail), and `requestEnterScores` retries it only when the encounter's data changed after the failure (see `contracts/enter-scores-push.md`).

**Alternatives considered**: Reuse `ENTER_GAMES`. Rejected: that code also wraps transient page errors; a distinct code lets logs, Sentry tags and the retry cron tell "data problem" from "browser problem".

## R4 — Completing an existing partial result

**Decision**: Replace the all-or-nothing `assertNoExistingResult` with a classification step:

| State on Toernooi.nl | Action |
| --- | --- |
| No filled rows, no team result | Fresh push: `clearFields`, enter all played games, save (today's path). |
| Team result entered without game rows | Skip, `RESULT_ALREADY_PRESENT` (today's behaviour). |
| Every filled row equals the Badman game with the order of that row | Complete: no `clearFields`; enter only the Badman games whose own row is empty; save. |
| Every played Badman game is already on its own row and equal | Nothing to enter: set `scoresSyncedAt`, audit as already complete, no save. |
| Any filled row differs from the Badman game with that row's order (including a Badman game sitting on another row) | Skip, `RESULT_ALREADY_PRESENT` (today's behaviour). |

A filled row *equals* a Badman game when the set of home member ids, the set of away member ids and the set scores are identical (player order within a pair ignored). The winner is compared only when neither side has set scores (walkover-type results); with scores present it follows from them. What the form's winner field holds for a normal game is checked on a real form before the repair (tasks, manual no-save check).

Comparison is **strictly row by row**: the row with header H is compared with the Badman game whose order maps to H (R1). A missing game is only ever entered on its own row, which must be empty.

**Rationale**:
- Decided by the product owner on 2026-11-30: a result that is not laid out the way Badman would lay it out is not treated as Badman's own and is left alone.
- Known consequence: in 9 men's encounters pushed since 20 November, Badman's game 4 sits on the third doubles row, because the old matcher placed it by line-up. Those encounters classify as conflict, are skipped by the repair and are reported to the federation for manual completion.
- Nothing already on Toernooi.nl is modified or cleared in complete mode, so the BAD-352 guarantee (C320 art. 62) holds.
- `readExistingResult` currently returns the selected option *values* of the player selects, which are Toernooi.nl internal ids. It must also return the selected option *text*; `selectPlayer` already relies on that text containing the member id.

**Alternatives considered**:
- *Match rows to Badman games by content and place a missing game on a free neighbouring row of the same kind.* Rejected by the product owner: it would repair the 9 encounters above automatically, but accepts a game on a row other than its own.
- *Admin force-push that clears and rewrites the form.* Rejected: reintroduces the overwrite BAD-352 removed.
- *Move misplaced games to their own row.* Rejected: that modifies existing rows.

**Checked on the live form, 2026-11-30 (read-only: signed in, opened three edit forms, read the rows, ran the classifier; nothing typed or saved, no database writes):**

- A selected player option reads `Surname, First name (M, 50077964)`: the member id is a separate token, so whole-token matching works. An empty slot of a doubles row has value `0`; the unused second slot of a singles row has value `""`.
- A saved set reads back from a text input as `21-19`; an unused third set is `""`.
- The winner field is a select with values `0` (none), `1`, `2`, `4`, `5`, `6`, `7`, `10`, `12` (one event also offers `106`, `107`). A retired game without sets showed `5`, equal to Badman's raw winner value.
- Match 43 (game 3 missing, others in place) classified `matches_badman`, missing `3`. Match 381 (game 4 on the third doubles row) classified `conflict`. Match 323 (complete, one walkover without sets) classified `matches_badman` with nothing missing.

Not exercised on the live form: typing a missing game into its row in complete mode.

## R5 — One-off repair

**Decision**: A script in `apps/scripts` (`repair-incomplete-result-pushes`) with two modes:
- default (dry run): select the encounters of the current season with `scoresSyncedAt` set and at least one played game without `visualCode`, and write the list (event, match, date, missing game orders) to a file for review and for the federation's approval;
- `--apply --list <file>`: for each encounter in the reviewed list, remember its `scoresSyncedAt`, clear it and request an `EnterScores` job through `requestEnterScores`; afterwards report per encounter from the audit log (completed / already complete / skipped / failed) and restore the remembered `scoresSyncedAt` for the skipped and failed ones, so the retry cron does not keep picking them up.

**Rationale**:
- A played game without `visualCode` is a precise marker: `enterGames` writes `visualCode` only for rows it enters. It reproduces the 32 encounters found by replaying the matcher and also covers the 9 earlier cases.
- Completed `EnterScores` jobs are removed from the queue (`removeOnComplete`), so no stale job blocks a new request. Clearing `scoresSyncedAt` additionally lets the retry cron pick up anything the script could not enqueue.
- Explicit list in, explicit report out satisfies FR-013 and the approval gate FR-013a; the repair logic itself is the normal push (R4), so it is tested with the feature.

**Alternatives considered**: An admin mutation or worker endpoint. Rejected: the worker's open admin endpoints were removed on purpose in v7.2.0 (`9ad3c8e14`), and a one-off does not justify new API surface.

## R6 — Audit record

**Decision**: Keep `LoggingAction.ResultPushed`; change `meta.games` to the games actually entered in that push and add `meta.alreadyPresent` (orders found on Toernooi.nl) and `meta.mode` (`fresh` | `completed` | `already_complete`). `ResultPushSkipped` is unchanged.

**Rationale**: One action keeps existing queries working; the new fields make SC-004 (no pre-existing game modified) checkable from the log.

**Alternatives considered**: New `ResultCompleted` action. Rejected: more enum and reporting churn for no extra information.

## R7 — Game leader may save line-ups, within a bounded period

**Decision**: Add a shared guard next to `assertResultEditWindowOpen` in `result-edit-window.ts` that checks both ends for the game leader: `encounter.date <= now <= encounter.date + 36h`. Before the start it throws a new classified error `ENCOUNTER_NOT_STARTED` (`{ encounterId, startsAt }`); after the end it throws the existing `RESULT_EDIT_WINDOW_CLOSED`. Use it in two places:
- `AssemblyResolver._canEditAssembly`: allow `user.id === encounter.gameLeaderId` under that guard. Captain, temp captain and claim-based paths are evaluated first and are not subject to it.
- `EncounterCompetitionResolver._canManageSide` (used by `updateTempTeamCaptain`): the game leader path, which has no time limit today, gets the same guard.

Refusal without any right stays `UnauthorizedException`.

**Rationale**:
- The start bound mirrors the app: the encounter form can be opened once the planned start has passed (`ActionCards.tsx`, `encounterFormCanBeOpened`: start time reached, same day). The app additionally requires the same calendar day to *open* the form; the backend end bound stays 36 hours so corrections remain possible the next day.
- Raised in review (2026-11-30): the game leader is appointed by the home club, possibly days ahead; with only an end bound the home side could change the away team's line-up or temporary captain before the encounter.
- Production data before v7.2.0: of 548 line-up saves by a game leader who was not that team's captain, 517 fell between the planned start and 36 hours after (512 within 6 hours of the start); 30 were before the start, 1 of them for the away team; 1 was after 36 hours. The bounded period keeps 94% of the previous use.
- Restores what the encounter form relies on: before v7.2.0, 28–46 encounters per week had a line-up saved during the encounter, almost always by the game leader; since `41781af69` it is 14.
- The three refusals are distinguishable for the form (FR-018): `ENCOUNTER_NOT_STARTED`, `RESULT_EDIT_WINDOW_CLOSED`, or neither code (no permission). One new error code in the shared registry.
- `createAssembly` already triggers `generateGames`, which since `c090eb096` does not rewrite games of a finished encounter, so saving a line-up cannot damage an entered result.

**Alternatives considered**: New claim for game leaders. Rejected: game leader is a per-encounter role stored on the encounter, same as in `updateGame` and `updateEncounterCompetition`.

## R8 — Encounter form (frontend repository)

**Decision**: Companion change in `badman-frontend` (`GameDialog.tsx`, `PlayerSelection.utils.ts`): `flushLocalPlayerUpdatesAndUpdateTeamFormations` must surface a failed `createAssembly` (it already receives `false` from `updateTeamFormation` and ignores it), `onSubmit` must not call `updateGame` in that case, restore the previous players, and show a message with team and reason (`RESULT_EDIT_WINDOW_CLOSED` vs. no permission). No backend dependency beyond R7; contract in [contracts/create-assembly.md](./contracts/create-assembly.md).

**Rationale**: Constitution Principle V keeps frontend code out of this repository; the contract document is the hand-off. Stories 1–5 do not depend on it.

**Alternatives considered**: Make line-up + game one atomic backend mutation. Rejected for a hotfix: new API surface and a frontend rewrite of the dialog; the spec explicitly does not require it.

## R9 — Scale and performance

**Decision**: No performance work. Complete mode adds one read of the form (already done by `readExistingResult`) and skips `clearFields` (saves ~5 s). Volume is unchanged: 150–190 pushes per week, serialized one at a time.

## Open points

- The 36-hour end was confirmed by the federation for result corrections only. Its use for line-ups and temporary captains is to be confirmed with the competition manager together with the repair approval. The row-by-row rule (R4) was confirmed on 2026-11-30.
