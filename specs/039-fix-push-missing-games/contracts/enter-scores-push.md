# Contract: EnterScores push (worker-sync)

Queue `sync`, job `EnterScores`, data `{ encounterId }`, job id `enter-scores-<encounterId>`. Trigger, retry policy (3 attempts, exponential backoff from 1 minute) and the `RetryFailedEncounterSync` cron are unchanged.

## Outcomes

| Outcome | Toernooi.nl | `scoresSyncedAt` | Audit | Job |
| --- | --- | --- | --- | --- |
| Fresh push | all played games entered, saved | set | `ResultPushed`, `mode: fresh` | completed |
| Completed | only missing games entered into empty rows, saved; existing rows untouched | set | `ResultPushed`, `mode: completed` | completed |
| Already complete | untouched | set | `ResultPushed`, `mode: already_complete` | completed |
| Result present and different (any row, or a game on another row than its own), or team result only | untouched | unchanged (null) | `ResultPushSkipped`, `reason: result_present` | failed `[RESULT_ALREADY_PRESENT]`, discarded |
| Season closed | untouched | unchanged | `ResultPushSkipped`, `reason: season_closed` | failed `[SEASON_CLOSED]`, discarded |
| A played game cannot be entered | untouched (no save) | unchanged (null) | none | failed `[GAME_NOT_ENTERED]`, discarded (no blind retries); retried after a data change, see below |

## Error code added

`EnterScoresErrorCode.GAME_NOT_ENTERED`

Message format (Bull `failedReason`, Sentry, dev mail):

```text
[GAME_NOT_ENTERED] Game <order> (<header or "no row">) of encounter <visualCode> could not be entered: <cause>
```

Causes, all found in the encounter's data before the form is touched: `game without order`, `no form rows for team type <type>` (e.g. NATIONAL), `no form row for order <n> and team type <type>`, `duplicate game order <n>`, `player <fullName> has no memberId`, `game has no players on team <1|2>` (not for walkover-type outcomes).

Problems with the state of the form are **not** `GAME_NOT_ENTERED`: `row <header> not found on the form`, `row <header> is not empty`, `<selector> not found on the form` and `player <memberId> could not be selected` fail with `[ENTER_GAMES]` and the same message body. They can be transient (form still clearing, autocomplete that did not stick), so they keep the normal retries and are not gated on a data change. Nothing is saved in either case.

The cause is in the encounter's data, so the job is discarded on the first failure (no backoff retries) and the existing failure mail goes to `DEV_EMAIL_DESTINATION` once.

## Retry after `GAME_NOT_ENTERED`

`requestEnterScores(queue, encounterId, { dataChangedAt })` retries a job that failed with `[GAME_NOT_ENTERED]` only when `dataChangedAt` is later than the job's failure time; otherwise it returns `skipped` (reason: `data unchanged since GAME_NOT_ENTERED`), and no mail is sent.

- The API passes the current time when a user saves the encounter (`updateEncounterCompetition`), so a manual save always retries.
- The `RetryFailedEncounterSync` cron passes the latest `updatedAt` of the encounter, its games and the players in those games. Player assignments (`GamePlayerMemberships`) carry no timestamps, so a change of players alone is only noticed when the game or a player record was modified as well. Known limitation: in that case the retry waits until a user saves the encounter again.

All other failure codes keep today's retry behaviour.

## Row placement

1. `order` → `ASSEMBLY_POSITION_ORDER[teamType][order - 1]` → header → row with that header text.
2. Fresh push: that row must be empty after `clearFields`.
3. Completing: only the row of the game's own order, and only when it is empty. A game is never entered on another row.

## Equality of an existing row and a Badman game

A filled row is compared with the Badman game whose order maps to that row's header, and with no other game. If that game is not played, or one of Badman's games sits on a different row, the result counts as different and the push is skipped.

Equal when all hold:
- member ids on side 1 (as a set) equal the game's team 1 member ids, same for side 2;
- set scores 1–3 are identical (empty equals null or 0–0);
- only when neither the row nor the game has any set score (walkover-type result): the row's winner value equals the game's winner. When set scores are present the winner is not compared, because it follows from the scores.

## Audit meta (`system.Logs`, `action = ResultPushed`)

```json
{
  "encounterId": "uuid",
  "visualCode": "43",
  "jobId": "enter-scores-<uuid>",
  "attempt": 1,
  "mode": "completed",
  "games": [{ "order": 3, "gameType": "D", "winner": 2, "sets": ["15-21", "18-21"] }],
  "alreadyPresent": [{ "order": 1, "row": "HD1" }, { "order": 2, "row": "HD2" }, { "order": 4, "row": "HD4" }]
}
```

`games` lists only what this push entered. Consumers that read `games` as "the full result" must use `games` + `alreadyPresent`.
