# Implementation Plan: Complete Result Pushes to Toernooi.nl

**Branch**: `hotfix/039-fix-push-missing-games` | **Date**: 2026-11-30 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `/specs/039-fix-push-missing-games/spec.md`
**Bug assessment**: [`.specify/bugs/encounter-push-missing-games/assessment.md`](../../.specify/bugs/encounter-push-missing-games/assessment.md)

## Summary

Result pushes to Toernooi.nl drop played games whose players differ from the saved assembly and still report success. The fix has four backend parts and one frontend companion:

1. **Push by game number** — the worker places each played game on the form row that belongs to its `order`, without looking at the assembly, and fails before saving (`GAME_NOT_ENTERED`) when a played game cannot be entered.
2. **Complete instead of skip** — when every row already on Toernooi.nl equals the Badman game of that row, the worker enters only the missing games on their own rows and leaves existing rows alone; any difference keeps today's skip.
3. **Honest audit** — `ResultPushed` lists the games actually entered, plus what was already present.
4. **Game leader may save line-ups** for the encounter they lead, from the planned start until 36 hours after it; the same period now also bounds the game leader's right to set temporary captains.
5. **One-off repair script** for all encounters of the season pushed with games missing, run after the federation's approval.
6. **Frontend companion** (separate repository): the game dialog does not save a game when the line-up save was refused.

Research and decisions: [research.md](./research.md).

## Technical Context

**Language/Version**: TypeScript 5.x on Node.js (version pinned by the repo)  
**Primary Dependencies**: NestJS, Bull (Redis), Sequelize (sequelize-typescript), Puppeteer via `@badman/backend-pupeteer`, Apollo GraphQL (code-first)  
**Storage**: PostgreSQL; no schema change, no migration. Audit rows in `system.Logs` get new `meta` keys (JSON)  
**Testing**: Jest per package (`apps/worker/sync`, `packages/backend-graphql`), co-located specs, mocked Puppeteer page and mocked Sequelize statics  
**Target Platform**: Render-hosted Linux services (`worker-sync`, `api`); one-off script run from `apps/scripts`  
**Project Type**: Backend monorepo (Turborepo + pnpm): one worker app, one GraphQL package, one scripts app  
**Performance Goals**: None new; pushes stay serialized one at a time, 150–190 per week. Complete mode is faster than a fresh push (no `clearFields`)  
**Constraints**: Never clear or modify a row that already holds a result on Toernooi.nl (BAD-352, C320 art. 62); never save a partial result; production hotfix off `main`; no frontend code in this repository (Constitution V)  
**Scale/Scope**: ~9 source files changed in `worker-sync`, 1 in `backend-queue`, 2 resolvers, the window helper and the error registry in `backend-graphql`, 1 new script, 2 docs; repair set 41 encounters on 2026-11-30

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| Principle | Applies | Status |
| --- | --- | --- |
| I. Code-first GraphQL via Sequelize models | No new entities or input types | Pass |
| II. Translation discipline | No `all.json` change in this repository. The new message of story 6 lives in the frontend repository's own translations | Pass |
| III. Transactional mutations | `createAssembly` keeps its existing write path; only the authorization check before it changes. Authorization stays in the resolver via `hasAnyPermission` plus the per-encounter game-leader check, as in `updateGame` | Pass |
| IV. Resolver test discipline | `assembly.resolver.spec.ts` extended following the reference pattern (mocked statics, fake `Player`, `restoreAllMocks`) | Pass |
| V. Frontend in a separate repository | Story 6 is specified here as a contract only ([contracts/create-assembly.md](./contracts/create-assembly.md)) and implemented in `badman-frontend` | Pass |
| Stack & workflow | No new dependency; `turbo run lint test --affected` must pass; Conventional Commits; hotfix branch off `main`, PR into `main`, then carry the fix to `develop` | Pass |
| Classified errors | Reuses `ErrorCode.RESULT_EDIT_WINDOW_CLOSED` and adds `ErrorCode.ENCOUNTER_NOT_STARTED` to the shared registry; both documented in `docs/result-entry-rules.md`. Worker-internal `EnterScoresErrorCode.GAME_NOT_ENTERED` is not a GraphQL code | Pass |

Post-design re-check (after Phase 1): no new violations. No entry in Complexity Tracking.

## Project Structure

### Documentation (this feature)

```text
specs/039-fix-push-missing-games/
├── plan.md              # This file
├── research.md          # Phase 0: decisions R1–R9
├── data-model.md        # Phase 1: fields used, audit meta, in-memory types
├── quickstart.md        # Phase 1: how to verify and how to run the repair
├── contracts/
│   ├── enter-scores-push.md   # push outcomes, GAME_NOT_ENTERED, row rule, audit meta
│   └── create-assembly.md     # permission table, errors, frontend dialog behaviour
├── checklists/requirements.md
└── tasks.md             # Phase 2 (/speckit-tasks), not created here
```

### Source Code (repository root)

```text
apps/worker/sync/src/app/processors/enter-scores/
├── enter-scores.processor.ts          # replace assertNoExistingResult with classify step;
│                                      #   fresh / completed / already_complete paths; audit meta
├── enter-scores.errors.ts             # + GAME_NOT_ENTERED; + phase "existing_result_check" reuse
├── encounter-form-page.service.ts     # pass-through for new helpers
├── pupeteer/
│   ├── enterGames.ts                  # place by order; accept target rows; return entered games;
│   │                                  #   throw instead of continue/abandon
│   ├── gameRows.ts                    # NEW: order → header, played-game filter, validation
│   ├── classifyExistingResult.ts      # NEW: pure comparison of form rows with Badman games
│   ├── readExistingResult.ts          # + playerLabels (selected option text)
│   ├── matchGamesToAssembly.ts        # removed from the push path (deleted if unused elsewhere)
│   └── __tests__/                     # gameRows.spec, classifyExistingResult.spec,
│                                      #   readExistingResult.spec (extended), enterGames coverage
└── __tests__/enter-scores.processor.spec.ts   # new paths

packages/backend-queue/src/
├── enter-scores-request.ts            # GAME_NOT_ENTERED: retry only after a data change
└── enter-scores-request.spec.ts

apps/worker/sync/src/app/processors/retry-failed-encounters/
└── retry-failed-encounters.processor.ts   # pass the latest data change to requestEnterScores

packages/backend-graphql/src/resolvers/event/competition/
├── assembly.resolver.ts               # _canEditAssembly: game leader within start..+36h
├── encounter.resolver.ts              # _canManageSide: same period for the game leader (temp captains)
├── result-edit-window.ts              # + guard with start bound (ENCOUNTER_NOT_STARTED)
└── *.spec.ts                          # assembly, encounter and result-edit-window specs: new cases

packages/backend-graphql/src/utils/
└── error-codes.ts                     # + ENCOUNTER_NOT_STARTED

apps/scripts/src/app/scripts/
└── repair-incomplete-result-pushes/   # NEW: dry-run list, --apply for a reviewed list, report

docs/
├── result-entry-rules.md              # completing a partial result; createAssembly row; code table
└── admin-permissions.md               # game leader's line-up and temp-captain rights and their period
```

Frontend companion (other repository, not part of this branch):

```text
badman-frontend/components/encounters/components/Games/components/GameDialog/
├── GameDialog.tsx                                  # stop before updateGame when a line-up save failed
└── components/PlayerSelection/PlayerSelection.utils.ts   # surface the failure and its reason
```

**Structure Decision**: Changes stay inside the existing apps and packages. The comparison and row-mapping logic goes into two new pure modules next to the Puppeteer helpers so it can be unit-tested without a browser; Puppeteer functions keep only DOM access.

## Design Notes

### Push flow after the change

```text
load_encounter → season_check → cookie_accept → sign_in → edit_mode
→ existing_result_check: readExistingResult → classifyExistingResult(rows, playedGames)
     empty            → clear_fields → enter_games(all played, own rows)
     matches, missing → enter_games(missing, each on its own row)                [no clear_fields]
     matches, none    → mark synced, audit already_complete, stop
     team result only / conflict → audit skipped, discard job (as today)
→ optional_fields (fresh push only) → input_validation → row_validation → save → audit
```

- Validation of the Badman side (unique orders, member ids, header exists) runs before anything is typed, so most `GAME_NOT_ENTERED` failures leave the form untouched.
- `optional_fields` (game leader name, shuttle, hours) are entered only on a fresh push; in complete mode the header fields already on Toernooi.nl are left as they are.
- `game.visualCode` is written for games entered and for games found already present, so the "played game without `visualCode`" marker is cleared by a successful repair.

### Release order

1. Backend hotfix (stories 1–5) → `main` → production.
2. Dry run of the repair script; list to the federation; approval (FR-013a). In the same message, confirm that the 36-hour end may also apply to line-ups and temporary captains.
3. Repair run; report; skipped encounters to the federation. At least 9 are expected to be skipped (a game on another row than its own, research R4).
4. Frontend companion (story 6) on the frontend's own release.
5. Carry the hotfix to `develop` (cherry-pick; the automatic back-merge is disabled).

### Risks

| Risk | Mitigation |
| --- | --- |
| More failed pushes right after release | Intended (spec assumption); the message names game and cause. A data failure is mailed once and retried only after the data changed, so the cron cannot repeat the mail on every run |
| Game leaders who used to prepare line-ups before the start (30 of 548 saves) are now refused | Accepted; a captain or club administrator can still save before the start. The message tells them the encounter has not started |
| A wrong equality rule completes a result it should have skipped | Equality is strict on players and sets; any doubt classifies as conflict; unit tests on real shapes from the 41 encounters; manual no-save check per quickstart before the repair |
| Player label on the form does not contain the member id for some players (e.g. added as unknown) | Such a row cannot be matched → conflict → skip and report; never a write |
| 9 known encounters have a game on another row than its own and are skipped by the repair | Accepted (decision of 2026-11-30); they are listed in the repair report for manual completion by the federation |
| `matchGamesToAssembly` used elsewhere | Check usages before deleting; keep the file if another caller exists |

### Terms

| In the spec | In code and tasks |
| --- | --- |
| line-up | assembly (`personal.Assemblies`); "team formation" in the frontend |
| game number | `Game.order` (1–8) |
| correction period | result edit window (`result-edit-window.ts`) |
| push | `EnterScores` job in worker-sync |

## Complexity Tracking

No constitution violations; nothing to justify.
