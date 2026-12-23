# Tasks: Complete Result Pushes to Toernooi.nl

**Input**: Design documents from `/specs/039-fix-push-missing-games/`
**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md)

**Tests**: Included. The constitution requires resolver tests (Principle IV), the plan lists the unit tests per module, and the logic at stake writes to an external system that cannot be undone.

**Organization**: Tasks are grouped by user story. Stories 1 and 2 share one code path and ship together as the MVP.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an unfinished task)
- **[Story]**: User story from spec.md (US1–US6)

## Path Conventions

- Worker: `apps/worker/sync/src/app/processors/enter-scores/` (abbreviated below as `ES/`)
- Resolvers: `packages/backend-graphql/src/resolvers/event/competition/` (abbreviated below as `RC/`)
- Scripts: `apps/scripts/src/app/scripts/`
- Frontend companion: repository `badman-frontend` (not this branch)

---

## Phase 1: Setup

**Purpose**: Make sure the branch builds and the existing tests are green before changing behaviour.

- [x] T001 Run `pnpm install --frozen-lockfile` and `pnpm turbo run test --filter=worker-sync --filter=@badman/backend-graphql` on `hotfix/039-fix-push-missing-games`; record the baseline result in the PR description draft
- [x] T002 [P] Confirm `matchGamesToAssembly` has no caller outside `ES/pupeteer/` (`grep -rn matchGamesToAssembly apps packages`) and note the result in `specs/039-fix-push-missing-games/research.md` under R1

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Pure building blocks every push story depends on. No behaviour change yet.

**⚠️ CRITICAL**: Phases 3–5 depend on this phase.

- [x] T003 Add `GAME_NOT_ENTERED` to `EnterScoresErrorCode` in `ES/enter-scores.errors.ts` and cover it in `ES/__tests__/enter-scores.errors.spec.ts`
- [x] T004 [P] Write failing unit tests in `ES/pupeteer/__tests__/gameRows.spec.ts` for: order → header for M, F and MX (all 8 orders each); `isPlayedGame` (winner > 0, a set with both scores, 0–0 and nulls are unplayed); `validatePlayedGames` returning a named problem for a duplicate order, a missing order, an order outside 1–8, a player without `memberId`, and a team type without row mapping (NATIONAL)
- [x] T005 Create `ES/pupeteer/gameRows.ts` with `headerForGameOrder(teamType, order)`, `isPlayedGame(game)`, `playedGames(encounter)` and `validatePlayedGames(games, teamType)` built on `ASSEMBLY_POSITION_ORDER` and `getHeaderForAssemblyPosition`; make T004 pass; export from `ES/pupeteer/index.ts`

**Checkpoint**: Row mapping and played-game rules exist and are tested, independent of any assembly.

---

## Phase 3: User Story 1 + 2 — Every played game is pushed, and never a partial save (Priority: P1) 🎯 MVP

**Goal**: A push places every played game on the row of its `order`, ignoring assemblies; if any played game cannot be entered, nothing is saved and the job fails with `GAME_NOT_ENTERED`.

**Independent Test**: Unit: an encounter whose game 3 has other players than the assembly is entered on all its rows; an encounter with a player without `memberId` throws before the save step. Manual: quickstart "Manual check against the real form", fresh encounter, no save.

### Tests for User Story 1 + 2

- [x] T006 [P] [US1] Write failing cases in a new `ES/pupeteer/__tests__/enterGames.spec.ts` with a mocked page: games are entered on the row of their order when players differ from the assembly; when no assemblies exist; when doubles pairs are saved under another position; unplayed games are skipped without error; the function returns the list of entered games
- [x] T007 [US2] Add failing cases to `ES/pupeteer/__tests__/enterGames.spec.ts`: throws `EnterScoresError` with code `GAME_NOT_ENTERED` and a message naming the game order and cause for (a) header row not on the form, (b) target row not empty in a fresh push, (c) player without `memberId`, (d) duplicate order; in each case no later game is typed after the failure is detected by validation
- [x] T008 [P] [US2] Add failing cases to `ES/__tests__/enter-scores.processor.spec.ts`: a `GAME_NOT_ENTERED` from `enter_games` never reaches `save`, leaves `scoresSyncedAt` untouched, writes no `ResultPushed`, and the job error keeps the `[GAME_NOT_ENTERED]` prefix; `ResultPushed.meta.games` equals the games returned by `enterGames`, with `mode: "fresh"`; a `GAME_NOT_ENTERED` failure discards the job on the first attempt and sends exactly one failure mail, to `DEV_EMAIL_DESTINATION` only
- [x] T009 [P] [US2] Add failing cases to `packages/backend-queue/src/enter-scores-request.spec.ts`: a failed job whose reason starts with `[GAME_NOT_ENTERED]` is retried when `dataChangedAt` is later than the job's failure time and skipped (reason `data unchanged since GAME_NOT_ENTERED`) otherwise or when no `dataChangedAt` is given; other failure codes behave as before
- [x] T010 [P] [US2] Add failing cases to `apps/worker/sync/src/app/processors/retry-failed-encounters/__tests__/retry-failed-encounters.processor.spec.ts`: the cron passes the latest `updatedAt` of the encounter, its games, their player memberships and those players as `dataChangedAt`; an unchanged encounter with a `GAME_NOT_ENTERED` job is counted as skipped

### Implementation for User Story 1 + 2

- [x] T011 [US1] Rewrite `enterGames` in `ES/pupeteer/enterGames.ts`: take the played games from `gameRows.ts`, run `validatePlayedGames` before touching the page, find each row by `headerForGameOrder`, enter players, sets and winner as today, return the entered games; remove the assembly lookup and the `continue` / `abandonGame` paths (depends on T005)
- [x] T012 [US2] In `ES/pupeteer/enterGames.ts`, throw `EnterScoresError(GAME_NOT_ENTERED)` using the message format of `contracts/enter-scores-push.md` for every cause in T007; make `validateAndRefillPlayerInputs` throw the same error when a refill still leaves a player empty
- [x] T013 [US2] Update `ES/enter-scores.processor.ts`: `enterGamesWithTransaction` returns the entered games and no longer wraps `GAME_NOT_ENTERED` into `ENTER_GAMES`; `saveIfAllowed` writes `ResultPushed` with `games` = entered games and `mode: "fresh"`; replace `toPushedGames(encounter)` by a mapper over the entered games; on `GAME_NOT_ENTERED` call `job.discard()` and treat the attempt as final in `handleFailure` so the dev mail is sent once
- [x] T014 [US2] In `packages/backend-queue/src/enter-scores-request.ts` add `isGameNotEntered(failedReason)` and an optional `{ dataChangedAt }` argument to `requestEnterScores` implementing the rule in `contracts/enter-scores-push.md` ("Retry after GAME_NOT_ENTERED"); keep the prefix in step with `EnterScoresErrorCode` the same way `RESULT_ALREADY_PRESENT` is (extend `ES/__tests__/enter-scores.errors.spec.ts`); make T009 pass
- [x] T015 [US2] Pass `dataChangedAt` from both callers: `new Date()` in `requestResultPush` in `RC/encounter.resolver.ts`, and the computed latest change in `findFailedEncounters` / `retryFailedEncounters` in `apps/worker/sync/src/app/processors/retry-failed-encounters/retry-failed-encounters.processor.ts`; make T010 pass (depends on T014)
- [x] T016 [US1] Update `ES/encounter-form-page.service.ts` so `enterGames` passes through the returned list; adjust `ES/__tests__/encounter-form-page.service.spec.ts`
- [x] T017 [US1] Delete `ES/pupeteer/matchGamesToAssembly.ts` and its cases in `ES/pupeteer/__tests__/assembly-logic.spec.ts` if T002 found no other caller; otherwise leave the file and remove only the import from `enterGames.ts`
- [x] T018 [US1] Run `pnpm turbo run test lint --filter=worker-sync`; `pnpm turbo run test --filter=@badman/backend-queue`; all tests of this phase pass

**Checkpoint**: New pushes are complete or fail loudly. This alone stops new incomplete results and can ship.

---

## Phase 4: User Story 3 — Badman completes its own incomplete result (Priority: P2)

**Goal**: When every filled row on Toernooi.nl equals, row by row, the Badman game of that row, only the empty rows are filled and nothing is cleared; any difference keeps today's skip.

**Independent Test**: Unit: classification cases below. Manual: quickstart steps 1–6 against the real form without saving (match 43 completes game 3; match 381 is skipped).

### Tests for User Story 3

- [x] T019 [P] [US3] Extend `ES/pupeteer/__tests__/readExistingResult.spec.ts` (failing): each row also returns `playerLabels` with the selected option text of the four player selects
- [x] T020 [P] [US3] Write failing unit tests in `ES/pupeteer/__tests__/classifyExistingResult.spec.ts`: `empty`; `team_result_only`; `matches_badman` with one missing game; `matches_badman` with nothing missing; `conflict` when a set score differs; when a player differs; when a filled row belongs to an unplayed Badman game; when Badman's game 4 sits on the third doubles row (case of match 381); player order within a pair is ignored; the winner is compared only for a game without set scores (walkover) and ignored when scores are present; a label without a member id is a conflict
- [x] T021 [P] [US3] Add failing cases to `ES/__tests__/enter-scores.processor.spec.ts`: `matches_badman` + missing → `clearFields` not called, `enterGames` called with only the missing games, optional fields not entered, save, `scoresSyncedAt` set, `ResultPushed` with `mode: "completed"`, `games` = added, `alreadyPresent` = found; nothing missing → no save, `scoresSyncedAt` set, `mode: "already_complete"`; `conflict` and `team_result_only` → `ResultPushSkipped`, job discarded, `[RESULT_ALREADY_PRESENT]`; a closed season still skips with `season_closed` exactly as before

### Implementation for User Story 3

- [x] T022 [US3] Extend `ES/pupeteer/readExistingResult.ts` to return `playerLabels` per row (selected option text); make T019 pass
- [x] T023 [US3] Create `ES/pupeteer/classifyExistingResult.ts`: pure function `(rows, resultEntered, playedGames, teamType) → ExistingResultClassification` per `data-model.md`, comparing strictly row by row with the equality rule of `contracts/enter-scores-push.md`; export from `ES/pupeteer/index.ts`; make T020 pass (depends on T005, T022)
- [x] T024 [US3] Let `enterGames` in `ES/pupeteer/enterGames.ts` accept an optional subset of games to enter (complete mode) and require each target row to be empty in both modes
- [x] T025 [US3] In `ES/enter-scores.processor.ts`, replace `assertNoExistingResult` by a `classifyExisting` step and branch per the push flow in `plan.md` (fresh / completed / already complete / skipped); write `game.visualCode` for games found present; add `alreadyPresent` and `mode` to the audit meta; make T021 pass (depends on T013, T023, T024)
- [x] T026 [US3] Update `docs/result-entry-rules.md`: when Badman completes an existing result, when it leaves it alone, and the changed `ResultPushed` meta (`games`, `alreadyPresent`, `mode`)
- [ ] T027 [US3] Run `pnpm turbo run test lint --filter=worker-sync`; then run the manual no-save check from `quickstart.md` steps 1–6 and note the outcome per step in the PR description; during that check, read what the form's winner field holds for a normal game and for a walkover and confirm the equality rule in `contracts/enter-scores-push.md` (adjust rule and T020 cases if it differs)

**Checkpoint**: A re-push of a partially pushed encounter completes it or leaves it alone; nothing existing is ever modified.

---

## Phase 5: User Story 4 — The already affected encounters are repaired (Priority: P2)

**Goal**: One reviewed, approved run re-pushes every encounter of the season that was pushed with played games missing, and reports the outcome per encounter.

**Independent Test**: Dry run against a copy or read-only connection lists the 41 encounters known on 2026-11-30 with their missing game orders and changes nothing.

### Tests for User Story 4

- [x] T028 [P] [US4] Write failing unit tests in `apps/scripts/src/app/scripts/repair-incomplete-result-pushes/repair-incomplete-result-pushes.service.spec.ts` (mocked model statics and queue): dry run selects synced encounters of the current season with a played game without `visualCode` and writes nothing; apply only touches ids present in the given list, clears `scoresSyncedAt` and calls `requestEnterScores` once per encounter; apply refuses to run without a list; report maps audit rows to `completed` / `already_complete` / `skipped` / `failed` and restores the remembered `scoresSyncedAt` for skipped and failed encounters only

### Implementation for User Story 4

- [x] T029 [US4] Create `apps/scripts/src/app/scripts/repair-incomplete-result-pushes/repair-incomplete-result-pushes.service.ts` and `index.ts` with `findAffected()`, `writeList(path)`, `apply(listPath)` (stores `previousScoresSyncedAt` per encounter in the list before clearing it) and `report(listPath)` (restores it for skipped and failed encounters) per research R5; make T028 pass (depends on T025 being released for `apply` to be useful)
- [x] T030 [US4] Wire the service into `apps/scripts/src/app/app.module.ts` and `apps/scripts/src/app/scripts/index.ts` (import the queue module from `@badman/backend-queue`, add the `workspace:*` dependency to `apps/scripts/package.json` if missing, run `pnpm install`), following how the existing scripts are selected and started
- [x] T031 [US4] Replace the indicative commands in `specs/039-fix-push-missing-games/quickstart.md` ("Repair run") with the real invocation
- [ ] T032 [US4] After the backend release: run the dry run against production, send the list to the competition manager, and obtain explicit approval for the repair run and for using the 36-hour end for line-ups and temporary captains (FR-013a); record the approval in the PR or the Linear issue
- [ ] T033 [US4] After approval: run `apply` for the reviewed list, then `report`; send the skipped encounters (at least 9 expected) to the competition manager and attach the report to the Linear issue

**Checkpoint**: Affected encounters are complete on Toernooi.nl or individually reported as skipped.

---

## Phase 6: User Story 5 — The game leader can keep the line-up correct during the encounter (Priority: P2)

**Goal**: The game leader of an encounter may save both teams' line-ups and set temporary captains from the planned start until 36 hours after it; before and after they are refused with a classified reason.

**Independent Test**: Resolver unit tests below. Independent of Phases 3–5; can be developed in parallel.

### Tests for User Story 5

- [x] T034 [P] [US5] Add failing cases to `RC/result-edit-window.spec.ts` for a new `assertGameLeaderWindowOpen(encounter, now)`: passes at the planned start and at start + 36h; throws `ENCOUNTER_NOT_STARTED` with `{ encounterId, startsAt }` one second before the start; throws `RESULT_EDIT_WINDOW_CLOSED` with `{ encounterId, deadline }` after 36 hours; passes when the encounter has no date
- [x] T035 [P] [US5] Add failing cases to `RC/assembly.resolver.spec.ts`: game leader with no other role saves the home and the away assembly inside the period; refused with `ENCOUNTER_NOT_STARTED` before the start and `RESULT_EDIT_WINDOW_CLOSED` after 36 hours; game leader of another encounter gets `UnauthorizedException`; a game leader who was replaced on this encounter gets `UnauthorizedException`; a game leader who is also captain of the team is not limited by the period; captain, temp captain and each claim behave as before; every refusal of the game leader path is logged with encounter id, team id and reason
- [x] T036 [P] [US5] Add failing cases to `RC/encounter.resolver.spec.ts` for `updateTempTeamCaptain`: the game leader path is allowed only inside the period, with the same two errors outside it; captain, temp captain and claim paths unchanged

### Implementation for User Story 5

- [x] T037 [US5] Add `ENCOUNTER_NOT_STARTED` to `packages/backend-graphql/src/utils/error-codes.ts`
- [x] T038 [US5] Add `assertGameLeaderWindowOpen` to `RC/result-edit-window.ts`, reusing `resultEditDeadline`; make T034 pass (depends on T037)
- [x] T039 [US5] Update `_canEditAssembly` in `RC/assembly.resolver.ts`: evaluate captain, temp captain and claims first; then, if `user.id === encounter.gameLeaderId`, call `assertGameLeaderWindowOpen` and allow; make T035 pass (depends on T038); log each refusal of a game leader with encounter id, team id and reason (SC-009)
- [x] T040 [US5] Update `_canManageSide` in `RC/encounter.resolver.ts` so the game leader path is subject to `assertGameLeaderWindowOpen` while the captain, temp captain and claim paths are evaluated first; make T036 pass (depends on T038); log each refusal the same way
- [x] T041 [P] [US5] Update `docs/result-entry-rules.md` (rows for `createAssembly` and `updateTempTeamCaptain`, `ENCOUNTER_NOT_STARTED` in the code table with its payload) and `docs/admin-permissions.md` (game leader's line-up and temp-captain rights and their period)
- [x] T042 [US5] Run `pnpm turbo run test lint --filter=@badman/backend-graphql`

**Checkpoint**: Game leaders can again keep line-ups in step during the encounter, and cannot touch them before it.

---

## Phase 7: User Story 6 — The encounter form never leaves a game and the line-up out of step (Priority: P3)

**Goal**: The game dialog does not save a game when a line-up save was refused. **Repository `badman-frontend`, own branch and release; not part of this hotfix branch.**

**Independent Test**: As a user without any role on the encounter, change the players of a game and submit: the game keeps its previous players and a message names the team and the reason.

- [ ] T043 [US6] Create a Linear issue for the frontend companion linking `specs/039-fix-push-missing-games/contracts/create-assembly.md` (section "Frontend"), and a branch in `badman-frontend` per that repository's conventions
- [x] T044 [P] [US6] In `badman-frontend/components/encounters/components/Games/components/GameDialog/components/PlayerSelection/PlayerSelection.utils.ts`: make `updateTeamFormation` return the failure reason (error code) instead of only `false`, and make `updateTeamPlayers` propagate it
- [x] T045 [US6] In `badman-frontend/components/encounters/components/Games/components/GameDialog/GameDialog.tsx`: make `flushLocalPlayerUpdatesAndUpdateTeamFormations` report which team's save failed; in `onSubmit` do not call `updateExistingGame` in that case, reset the local players to `game.homePlayers` / `game.awayPlayers`, and show a message for `ENCOUNTER_NOT_STARTED`, `RESULT_EDIT_WINDOW_CLOSED` or no permission (depends on T044)
- [x] T046 [P] [US6] Add the message keys (five, including `errorUpdatingPlayers`) to the backend translations in `packages/backend-translate/assets/i18n/{en,nl_BE,fr_BE}/all.json` via translation-manager (the frontend pulls them from the backend; `i18n.generated.ts` is regenerated when the API boots)
- [x] T047 [US6] Extend `badman-frontend/components/encounters/components/Games/components/GameDialog/__tests__/GameDialog.submit.test.tsx`: refused home save, refused away save, one of two refused, scores-only change makes no `createAssembly` call

**Checkpoint**: Even when a line-up save is refused, game and line-up stay in step.

---

## Phase 8: Polish & Cross-Cutting Concerns

- [x] T048 [P] Run `prettier --check .` and `pnpm turbo run lint test --affected` with `TURBO_SCM_BASE=origin/main`
- [x] T049 Open the PR `hotfix/039-fix-push-missing-games` → `main` with a Conventional Commit title (`fix(sync): …`); state in the description that Constitution Principles III, IV and V are touched and how; link the spec, plan and bug assessment
- [ ] T050 After the production deploy, run the weekly success queries from `quickstart.md` ("Success measure after release") for the first two weeks and add the numbers to the Linear issue: pushed-with-missing-games (SC-001), line-ups saved during the encounter (SC-007), games deviating from the line-up (SC-008), and the count of logged game-leader refusals (SC-009)
- [ ] T051 Carry the hotfix to `develop` by cherry-pick (the automatic back-merge is disabled) and open the PR into `develop`
- [x] T052 [P] Add an entry to `docs/tech-debt.md` only if T017 kept `matchGamesToAssembly.ts` as dead code (not needed: T017 deleted it)

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: none
- **Foundational (Phase 2)**: after Setup; blocks Phases 3, 4 and 5
- **US1 + US2 (Phase 3)**: after Foundational
- **US3 (Phase 4)**: after Phase 3 (same files: `enterGames.ts`, `enter-scores.processor.ts`)
- **US4 (Phase 5)**: code after Phase 4; T032–T033 after the production release and the federation's approval
- **US5 (Phase 6)**: after Setup only; independent of Phases 2–5
- **US6 (Phase 7)**: other repository; needs T037 released for the `ENCOUNTER_NOT_STARTED` message, otherwise independent
- **Polish (Phase 8)**: after Phases 3–6

### User Story Dependencies

```text
Setup → Foundational → US1+US2 → US3 → US4 (code) → release → approval → US4 (run)
Setup → US5 ───────────────────────────────────────┘
                 US5 (released) → US6 (frontend)
```

### Within Each User Story

- Tests are written first and must fail before the implementation task that makes them pass.
- Pure modules (`gameRows`, `classifyExistingResult`, `result-edit-window`) before the code that calls them.
- The processor is changed last in each phase.

### Parallel Opportunities

- T004 while T003 is done; T006, T008, T009, T010 together (T007 shares a file with T006); T019, T020, T021 together; T034, T035, T036 together.
- Phase 6 (US5) can run in parallel with Phases 2–4: different package, different files.
- Phase 7 (US6) can be prepared in parallel once the contract is agreed.

---

## Parallel Example: User Story 3

```bash
# Tests first, all in different files:
Task: "T019 readExistingResult.spec.ts — playerLabels"
Task: "T020 classifyExistingResult.spec.ts — classification cases"
Task: "T021 enter-scores.processor.spec.ts — completed / already_complete / skipped paths"

# In parallel with the whole of Phases 2–4, in another package:
Task: "T034–T042 User Story 5 in packages/backend-graphql"
```

---

## Implementation Strategy

### MVP First (User Stories 1 + 2)

1. Phase 1 and Phase 2.
2. Phase 3. Validate with unit tests and the no-save manual check on a fresh encounter.
3. This already stops new incomplete results; it can be released on its own if the rest is delayed.

### Incremental Delivery

1. Phases 1–3 → new pushes are complete or fail visibly.
2. Phase 4 → partial results can be completed; Phase 6 → game leaders keep line-ups in step. One hotfix PR to `main`.
3. Release → dry run → federation approval → repair run (Phase 5, T032–T033).
4. Frontend companion (Phase 7) on the frontend's own release.
5. Carry to `develop` (T051).

### Parallel Team Strategy

- Developer A: Phases 2 → 3 → 4 (worker-sync).
- Developer B: Phase 6 (backend-graphql), then Phase 5 code (scripts), then Phase 7 (frontend).

---

## Notes

- Never run the worker with `ENTER_SCORES_ENABLED=true` against production while developing; the manual checks in `quickstart.md` stop before saving.
- No migration, no `all.json` change in this repository.
- T032 and T033 are operational tasks with an external approval gate; they are not code and must not be started before the release.
- Commit per task or per logical group with Conventional Commits; do not squash away the test-first order within the branch if reviewers want to see it.
