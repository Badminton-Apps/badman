# Quickstart: verifying the fix

## Unit tests (no database, no browser)

```bash
pnpm turbo run test --filter=worker-sync
pnpm turbo run test --filter=@badman/backend-graphql
pnpm turbo run lint --filter=worker-sync --filter=@badman/backend-graphql
```

What should be covered:
- row mapping by `game.order` for M, F and MX, including a game whose players differ from the assembly and an encounter without assemblies;
- `GAME_NOT_ENTERED` for a played game with a player without `memberId`, a duplicate order, a missing form row; save step never reached;
- classification of an existing result: empty, team result only, conflict (including a Badman game on another row than its own), matches, already complete;
- complete mode: `clearFields` not called, only missing games entered, existing rows untouched;
- audit meta: `games` = entered only, `alreadyPresent`, `mode`;
- `GAME_NOT_ENTERED` retry rule: job discarded on first failure, one dev mail, retried only after the encounter's data changed or a user saves the encounter;
- `createAssembly`: game leader allowed for home and away from the planned start until 36 hours after, `ENCOUNTER_NOT_STARTED` before, `RESULT_EDIT_WINDOW_CLOSED` after, not allowed for another encounter, existing roles unchanged;
- `updateTempTeamCaptain`: the same period for the game leader, other roles unchanged.

## Manual check against the real form (no save)

Follow [`docs/enter-scores-local-browser.md`](../../docs/enter-scores-local-browser.md) with `ENTER_SCORES_ENABLED` unset, so the job fills the form in a visible browser and stops before saving.

1. Pick an affected encounter from the bug assessment list, e.g. match 43 of event `7C182DF5…` (game 3 missing, the other games on their own rows).
2. Enqueue `EnterScores` for it.
3. Expect: no "clear fields", rows already filled are left alone, game 3 is typed into the third doubles row, log line `mode=completed`.
4. Pick a complete encounter: expect "already complete", nothing typed.
5. Pick match 381 of event `88774B10…` (game 4 sits on the third doubles row): expect `RESULT_ALREADY_PRESENT`, nothing typed.
6. Pick an encounter whose result was changed on Toernooi.nl by hand: expect `RESULT_ALREADY_PRESENT`, nothing typed.

## Repair run (production, after release and federation approval)

The script runs from `apps/scripts` with `SCRIPT=repair-incomplete-result-pushes`. It needs the production database **and the production Redis** (the queue worker-sync reads), and `NODE_ENV` must not be `test` (the database module wipes the database in test mode).

```bash
pnpm turbo run build --filter=scripts

# 1. List (read-only): writes the affected encounters of the season to a file for review
SCRIPT=repair-incomplete-result-pushes REPAIR_MODE=list REPAIR_SEASON=2026 REPAIR_FILE=repair-2026.json node apps/scripts/dist/main.js

# 2. Apply, only after the competition manager approved this exact list
SCRIPT=repair-incomplete-result-pushes REPAIR_MODE=apply REPAIR_FILE=repair-2026.json REPAIR_APPROVED_BY="<name, where and when>" node apps/scripts/dist/main.js

# 3. Report, once the worker has processed the jobs; run again while some are pending
SCRIPT=repair-incomplete-result-pushes REPAIR_MODE=report REPAIR_FILE=repair-2026.json node apps/scripts/dist/main.js
```

- `apply` touches only the encounters in the file, clears their sync mark, requests a push, and records the approval and the request time in the file. To repair one encounter first, apply a copy of the file with that single entry.
- `report` writes `repair-2026.report.json`: `completed`, `already_complete`, `fresh`, `skipped` (with the reason), `failed` (with the job error) or `pending`. For `skipped` and `failed` it restores the previous sync mark, so the daily retry does not pick them up again. Send the skipped ones to the federation.
- Run step 1 only once this fix is live in production, right before asking for approval. Until then every push can still drop games, and `list` only finds the encounters that are affected at the moment it runs; an older list misses the pushes made since.
- Read-only counts: on 2026-12-01, 42 encounters with 65 missing games (33 encounters pushed since 16 November); on 2026-12-04, 47 encounters with 75 missing games (5 more pushed on 1 and 3 December: matches 584, 628, 521, 468, 453).

## Success measure after release

Weekly: number of encounters with `scoresSyncedAt` set and a played game without `visualCode`. Target 0 (was 15–17 per week).

Also weekly, for the first two weeks:

- encounters with a line-up saved after the planned start (SC-007; 28–46 per week before v7.2.0, 14 after);
- pushed encounters with a played game whose players differ from the saved line-up (SC-008; replay query from the bug assessment, target below 1%);
- logged refusals of a game leader's line-up or temporary-captain change, by reason (SC-009).
