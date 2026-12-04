# Bug Assessment: Encounters on Toernooi.nl are missing game results since v7.2.0

- **Slug**: encounter-push-missing-games
- **Created**: 2026-11-30
- **Source**: https://dashdotdigital.slack.com/archives/C0AG29EQV2L/p1796028702988329 (Slack thread, read through the Slack connector; host `dashdotdigital.slack.com`, policy branch: `confirmed-by-user` — the user supplied the link and asked for it to be read)
- **Verdict**: valid (confirmed on production data, 2026-11-30)
- **Severity**: high

## Report (verbatim or summarized)

Jeroen Casier (Badminton Vlaanderen), 2026-11-30 09:51 CET:

> Since the last changes, a new problem popped up with syncing encounters. There are multiple encounters where not all matches are synced (and there are no walkovers/injuries, so all matches were played). […] it seems to be related with the last changes that were put live (since the oldest encounter is from 18/11).
>
> All these encounters have one or more match results missing. This influences ranking results, causes questions/complaints from players and would be a lot of manual work to fix myself. Is there time today to take a look at what's happening? And if possible, correctly re-sync all those encounters with missing results.

19 encounters listed (`badvla.tournamentsoftware.com/sport/teammatch.aspx?id=<event>&match=<n>`):

| Event (visualCode) | Matches |
| --- | --- |
| `7C182DF5-153D-443A-86DB-C21A50E46372` | 107, 1027, 43 |
| `88774B10-ACF3-4F2F-B616-9A803C8B3880` | 867, 1145, 436, 377, 515, 381 |
| `F8F38CB8-03DE-4D60-B78F-7B04D16E86E1` | 8 |
| `F4D8C93E-D12D-4116-86CF-A63A6B9B6046` | 392, 1321, 239, 22, 1356 |
| `E0230E0A-A3D9-4E95-BA2B-6E8E8D252B6C` | 476, 457, 540 |
| `94221C4E-32DF-432D-BCC5-F130BA772054` | 190 |

Reply from Arno: suspects the changes that stop results on Toernooi.nl from being overwritten.

The Toernooi.nl pages themselves were **not** fetched (host not on the safe list, no confirmation asked yet), so which rows are missing per encounter is still unknown.

## Symptom

Encounters that were fully played and fully entered in Badman show only some of their games on Toernooi.nl; one or more game rows have no result. Expected: every played game of a finished encounter is pushed. First affected encounter is dated 18 Nov 2026, two days after v7.2.0 (16 Nov) went live.

## Reproduction

Confirmed on production data (read-only queries), not yet reproduced locally:

1. Both teams save an assembly before the encounter.
2. During the encounter the game leader enters a game with players that differ from the saved assembly for that position (other pairing, substitute), and the assembly is not updated to match.
3. The encounter is marked finished; `EnterScores` runs once and reports success.
4. The deviating games are missing on Toernooi.nl; in Badman those games have no `visualCode`.

## Suspected Code Paths

- `apps/worker/sync/src/app/processors/enter-scores/pupeteer/matchGamesToAssembly.ts:72-150` — a game is only pushed when its player ids equal the saved assembly's players for a position exactly. A game that matches no position only produces a `warn` (`No matching game found for …`). Players without `memberId` or with `unknown` in it are filtered out first, so such a game can never match.
- `apps/worker/sync/src/app/processors/enter-scores/pupeteer/enterGames.ts:206-216` — positions without a matched game are skipped with a `debug` log and `continue`.
- `apps/worker/sync/src/app/processors/enter-scores/pupeteer/enterGames.ts:287-300` — a player without `memberId` abandons the whole row (players may already be half filled in), again without failing the job.
- `apps/worker/sync/src/app/processors/enter-scores/enter-scores.processor.ts:546-556` (`saveIfAllowed`) — saves whatever is on the form, sets `scoresSyncedAt`, and writes a `ResultPushed` audit row built from **all** `encounter.games` (`toPushedGames`), not from the rows that were really entered. The audit log therefore claims skipped games were pushed.
- `apps/worker/sync/src/app/processors/enter-scores/enter-scores.processor.ts:526-544` (`assertNoExistingResult`, new in v7.2.0, commit `0ba235306`) — any filled row on Toernooi.nl discards the job. Before v7.2.0 every attempt ran `clearFields()` and re-entered everything.
- `packages/backend-queue/src/enter-scores-request.ts:38-40` and `retry-failed-encounters.processor.ts` — a `RESULT_ALREADY_PRESENT` failure is never retried, by the API or by the cron.
- `packages/backend-graphql/src/resolvers/event/competition/assembly.resolver.ts` (`_canEditAssembly`, new in v7.2.0, commit `41781af69`) — only the team's captain, temp captain or club/encounter admins may save an assembly. The game leader is not in that list.
- `packages/backend-competition/encounter-games/src/services/encounter-games-generation.service.ts:107-113` (changed in v7.2.0, commit `c090eb096`) — games of a finished encounter are no longer refreshed from the assembly.
- `apps/worker/sync/src/app/controllers/admin.controller.ts` — removed in v7.2.0 (`9ad3c8e14`); it was the manual way to re-push an encounter.

## Root Cause Hypothesis

Confidence: **high** for the mechanism, **medium to high** for the trigger.

**Mechanism (confirmed).** `enterGames` only enters a game whose players equal the saved assembly for a position, and silently drops the rest; the job still saves and reports success. All 17 listed encounters that Badman pushed have exactly one `ResultPushed` audit row on attempt 1 and no `ResultPushSkipped`. Replaying the matcher on their data finds 1 to 4 games per encounter whose players match no assembly position, and exactly those games have no `visualCode`.

**Trigger new in v7.2.0 (confirmed against the frontend code, see last section).** The share of pushed encounters with dropped games went from about 0.5% per week (Sep to mid Nov) to about 10% from the week of 16 Nov. In the same week, assemblies saved after the encounter started fell from roughly 25% of encounters to under 10%, and saves of the away team's assembly during the encounter fell from about 28 per week to 1 or 2. Before the release these saves were almost always made by the game leader. Since `41781af69` (#1154) `createAssembly` rejects anyone who is not that team's captain, temp captain or club admin, so the game leader can no longer keep the assembly in line with what was played. The line-up change now lands only on the game, and the push drops it.

**Jad's overwrite guard (BAD-352) is not the cause.** It never fired on these encounters. It does block the repair: a re-push is discarded as `RESULT_ALREADY_PRESENT`, the retry cron skips it, and the admin re-push endpoint was removed.

Two listed encounters are a different case: match 239 and 1321 of event `F4D8…` are not marked finished in Badman and were never pushed, so whatever is on Toernooi.nl for them did not come from Badman.

## Proposed Remediation

**Preferred**:

1. *Stop dropping games (the actual fix).* Map games to form rows by `game.order` and game type (`assemblyPositions.ts` already maps position to header) instead of requiring the players to equal the assembly. If a played game still cannot be mapped, throw `EnterScoresError(ENTER_GAMES)` before the save step so a partial result is never saved or reported as success.
2. *Decide who may save an assembly during an encounter.* Either allow the game leader in `_canEditAssembly` again, or accept that the assembly is only the pre-match line-up. With change 1 the push no longer depends on this, so it becomes a product decision rather than part of the hotfix.
3. *Repair the affected encounters.* 32 encounters / 54 games since 16 Nov (list below; Jeroen found 17). Let Badman complete a result it pushed itself: when the rows already on Toernooi.nl agree with Badman's games, fill only the empty rows and skip `clearFields()`; any disagreement keeps today's skip. Then reset `scoresSyncedAt` for the 32 and re-queue.
4. Make the `ResultPushed` audit row list the rows actually entered.

**Alternatives**:
- Admin-only force push for named encounters. Quickest repair, but reintroduces the overwrite risk BAD-352 removed.
- Only re-allow the game leader to save assemblies. Restores the old 0.5% rate but leaves the silent drop in place.

**Files likely to change**:
- `apps/worker/sync/src/app/processors/enter-scores/pupeteer/matchGamesToAssembly.ts`
- `apps/worker/sync/src/app/processors/enter-scores/pupeteer/enterGames.ts`
- `apps/worker/sync/src/app/processors/enter-scores/enter-scores.processor.ts`
- `apps/worker/sync/src/app/processors/enter-scores/pupeteer/readExistingResult.ts`
- `packages/backend-graphql/src/resolvers/event/competition/assembly.resolver.ts` (only if change 2 goes the "allow game leader" way)
- `docs/result-entry-rules.md`

**Tests to add or update**:
- `matchGamesToAssembly`: game whose players differ from the assembly is mapped by order; crossed doubles pairings (case of match 381) map to the right rows.
- `enterGames` / processor: an unmappable played game fails the job with `ENTER_GAMES` and the save step is never reached.
- Processor: existing rows that agree with Badman → only empty rows are filled, `clearFields` not called; one disagreeing row → `RESULT_ALREADY_PRESENT`.
- Audit log lists entered rows only.

## Risks & Considerations

- Change 2 relaxes a rule BV confirmed (never overwrite). Comparing existing rows must be strict; when unsure, skip. Worth confirming the wording with Jeroen.
- Failing loudly (change 1) turns silent partial pushes into failed jobs and failure mails. Expect more of those at first; that is the point, but the dev mailbox will notice.
- The order-based fallback can put a game on the wrong row if Badman's `order` is wrong for that team type. Keep the exact player match as the first choice.
- This is a bug live in production, so the fix is a `hotfix/*` off `main` per the branching rules. Confirm before branching.
- Every week without a fix adds more permanently partial encounters and wrong ranking points.

## Open Questions

- [NEEDS CLARIFICATION: is `game.order` reliable enough to map to the Toernooi.nl row for every team type (M, F, MX, national)? Check against the 6 pre-release cases too.]
- [NEEDS CLARIFICATION: does the frontend show the game leader that the assembly save was rejected, or fail quietly? Frontend repo not checked.]
- [NEEDS CLARIFICATION: is BV fine with Badman completing a partial result it pushed itself (repair step)?]
- [NEEDS CLARIFICATION: matches 239 and 1321 — who entered the partial result on Toernooi.nl?]
- Worker-sync logs for one job (e.g. encounter `6724fa76-6da2-47bc-ab6a-7f83786f33aa`, 28 Nov 22:06–22:12) should show `No matching game found for double3`; nice to have, no longer needed for the diagnosis.

## Production Evidence (read-only, 2026-11-30)

Weekly share of pushed encounters with at least one played game that matches no assembly position:

| Week synced | Pushed | With dropped games | Games dropped |
| --- | --- | --- | --- |
| 09-07 … 11-02 (9 weeks) | 50–183 per week | 0–1 per week | 6 in total |
| 11-09 | 128 | 3 | 3 |
| 11-16 | 154 | 15 | 27 |
| 11-23 | 167 | 17 | 27 |

Encounters with an assembly saved after the start time: 28–46 per week before 16 Nov, 14 per week after; away-team assembly saved during the encounter: 12–38 per week before, 2 and 1 after.

All encounters pushed since 16 Nov with dropped games (event, match, date, game orders missing on Toernooi.nl):

```
7C182DF5-153D-443A-86DB-C21A50E46372 match 107  11-19  games 4,6
7C182DF5-153D-443A-86DB-C21A50E46372 match 678  11-20  games 2
7C182DF5-153D-443A-86DB-C21A50E46372 match 173  11-20  games 6
7C182DF5-153D-443A-86DB-C21A50E46372 match 918  11-28  games 2
7C182DF5-153D-443A-86DB-C21A50E46372 match 43  11-28  games 3
7C182DF5-153D-443A-86DB-C21A50E46372 match 1027  11-29  games 7
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 456  11-16  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 143  11-16  games 2
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 485  11-19  games 2,4
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 740  11-20  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 20  11-20  games 7,8
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 381  11-22  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 224  11-22  games 2,4
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 618  11-22  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 475  11-23  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 515  11-23  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 269  11-27  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 377  11-28  games 2,3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 862  11-29  games 3
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 867  11-29  games 7
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 1145  11-29  games 6
88774B10-ACF3-4F2F-B616-9A803C8B3880 match 436  11-29  games 2,3
94221C4E-32DF-432D-BCC5-F130BA772054 match 190  11-29  games 7
E0230E0A-A3D9-4E95-BA2B-6E8E8D252B6C match 540  11-22  games 2,3
E0230E0A-A3D9-4E95-BA2B-6E8E8D252B6C match 476  11-29  games 2,6,7,8
E0230E0A-A3D9-4E95-BA2B-6E8E8D252B6C match 457  11-29  games 6,7,8
F4D8C93E-D12D-4116-86CF-A63A6B9B6046 match 1356  11-18  games 1,3
F4D8C93E-D12D-4116-86CF-A63A6B9B6046 match 22  11-22  games 1,2
F4D8C93E-D12D-4116-86CF-A63A6B9B6046 match 552  11-26  games 7
F4D8C93E-D12D-4116-86CF-A63A6B9B6046 match 1034  11-27  games 8
F4D8C93E-D12D-4116-86CF-A63A6B9B6046 match 392  11-29  games 7
F8F38CB8-03DE-4D60-B78F-7B04D16E86E1 match 8  11-22  games 2,3
```


## Double-check and Frontend Findings (2026-11-30, second pass)

**Frontend (`badman-frontend`, `origin/main` at `3fe54560`, released 2026-11-16).** The frontend is the missing link, not a separate cause:

- `components/encounters/components/Games/components/GameDialog/GameDialog.tsx` (`flushLocalPlayerUpdatesAndUpdateTeamFormations`): when the game leader changes players in the game dialog, the dialog first calls `createAssembly` for the home and/or away team (`PlayerSelection.utils.ts`, `updateTeamFormation`) and then `updateGame`.
- `updateTeamFormation` catches a failed `createAssembly`, shows the toast `errors.errorUpdatingTeamFormation` and returns `false`. Nothing checks that return value, so `updateGame` still runs with the new players.
- Result: the game gets the new line-up, the assembly keeps the old one. This is the only place the assembly was kept in line during an encounter, and it runs as the game leader.
- The only encounter-form change in the 16 Nov frontend release is `45e61098` ("cut request chain when saving a game"). It changes refetching and busy state; the `createAssembly` then `updateGame` order is unchanged. Not a cause.

**Data re-check on the 32 affected encounters.**

- In all 32 the game leader is not the away team's captain or temp captain and holds no direct claim on the away club; in 22 of 32 the game leader is not the home captain either. Role-based claims were not checked.
- The away assembly was saved during the encounter in 1 of 32, the home assembly in 8 of 32.
- Of the 53 dropped games: 37 have both pairs present in the assembly but at a different position than the game (the position was never updated), 10 deviate on the home side only, 6 on the away side only.

**Conclusion.** Backend `41781af69` (#1154) rejects the game leader's `createAssembly`; the frontend ignores that failure and saves the game anyway; the push then drops the game because it no longer matches the assembly. Confidence: high. Not verified: an actual rejected `createAssembly` request in API logs or Sentry for one of these encounters.

**Additional fix candidates this adds.**
- Backend: allow the encounter's game leader in `_canEditAssembly` (restores the pre-release behaviour in one line; safe short-term mitigation).
- Frontend: do not continue to `updateGame` when the team formation save failed, or stop saving the assembly from the game dialog once the push no longer depends on it.
