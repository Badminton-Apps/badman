# Research: Slow Queries and Missing Indexes

**Spec**: [spec.md](spec.md) | **Date**: 2026-11-25

This file holds the candidate list and the measurements. "Before" is measured on the local copy of production (see the spec's measurement method) before a fix; "after" on the same copy with the fix. Production numbers after deploy go in the last section.

Evidence codes: **S** = Sentry traces (30 days), **P** = production statistics views (since 2026-04-08), **A** = code audit.

## Candidates

### Group A: missing and duplicate indexes (User Story 1)

Measured with `measurements/group-a.sql` (one lookup per filter, the largest team, draw, club and so on) before and after `measurements/group-a-indexes.sql`. The after column was measured again on a clone of the copy with the BAD-412 migrations applied (`20261130100000-add_s2_missing_indexes.js`, `20261130100100-drop_duplicate_indexes.js`), with the same results within measurement noise; A8 shows the values of that run. Warm median of 4 runs on the copy. A single lookup looks cheap in milliseconds; the gain comes from how often it runs (see the sequential scan counts). The 16 indexes take about 50 MB in total, 17 MB of it for `RankingPoints (systemId, rankingDate)`.

| ID | Table and columns | Used by | Evidence | Before | After |
| --- | --- | --- | --- | --- | --- |
| A1 | `public."Players" (sub)` | `PermGuard`: user lookup on every authenticated request (`backend-authorization/src/decorators/auth.decorator.ts`) | P: 9.1M sequential scans, 404 billion rows read | 6.7 ms, 1,430 pages | 0.02 ms, 3 pages |
| A2 | `personal."Notifications" ("sendToId") WHERE read = false` | `GetNotifications`, polled every 30 s; also `markAllNotificationsAsRead` (`read <> true`: PostgreSQL rewrites it and `read = false` to the same condition, so it uses the partial index too; checked with EXPLAIN on the copy) | S: 443k requests; P: 4.0M sequential scans | 2.9 ms, 1,056 pages | 0.12 ms, 91 pages |
| A3 | `event."Entries" ("teamId")`, `("drawId")`, `("subEventId")` | team entry, draw and sub-event entries, line-up check, enrollment, standings loader, sync | P: 8.0M sequential scans, 1.07 trillion rows read | 27–29 ms, 5,424 pages (each filter) | 0.01–0.05 ms, 4–11 pages |
| A4 | `event."Standings" ("entryId")` | `entry.standing`, sync | P: 4.0M sequential scans, 755 billion rows read | 26 ms, 4,928 pages | 0.02 ms, 4 pages |
| A5 | `event."EncounterCompetitions" ("drawId")`, `("homeTeamId", date)`, `("awayTeamId", date)` | calendars, draw encounters, change-request checks, sync per draw | P: 2.4M sequential scans, 180 billion rows read | 4.7–4.9 ms, 1,697 pages | 0.04–0.06 ms, 14–46 pages |
| A6 | `personal."Assemblies" ("encounterId")` | encounter assemblies, game generation in sync | P: 12.0M sequential scans, 110 billion rows read | 0.9 ms, 1,216 pages | 0.02 ms, 3 pages |
| A7 | `event."EncounterChanges" ("encounterId", "createdAt" DESC)`, `event."EncounterChangeDates" ("encounterChangeId")` | encounter change state on every encounter in a list | P: 3.4M sequential scans on change dates | 0.3–0.6 ms, 62–181 pages | 0.02–0.03 ms, 3–7 pages |
| A8 | `public."TeamPlayerMemberships" ("teamId")`, `public."ClubPlayerMemberships" ("clubId")` | team players, club players | P: 134k / 13.6k sequential scans; existing indexes start with `playerId` | team 0.49 ms, 147 pages (34 rows); club 0.85 ms, 480 pages (1,138 rows) | team 0.03 ms, 14 pages; club 0.33 ms, 146 pages |
| A9 | `event."Games" ("playedAt")`, `ranking."RankingPoints" ("systemId", "rankingDate")` | ranking recalculation per period (workers) | A; P: `Games` 320 sequential scans, 175M rows read | games 45 ms, 19,292 pages; points 57 ms, 8,274 pages | games 3.2 ms, 6,778 pages; points 4.1 ms, 2,922 pages |
| A10 | Drop `players_id` and `players_slug` (no foreign key depends on them; all use `Players_pkey`), `lastPlaces_ranking_index` and `ranking_index` | every write to these tables | P: index list and usage; checked on the copy | | |

A8 measures the membership lookup on its own. A first version joined `Players`, whose rows dominated the pages and hid the effect of the index. A club lookup returns over a thousand memberships, and A9 a month of games or points. Those lookups read the pages that hold their rows, so their gain is in time (3 to 14 times faster), not a 90% page drop.

A10 in detail:

- `players_id` and `lastPlaces_ranking_index` have high scan counts in production, but each is identical to an index that stays (`Players_pkey`, `lastPlaces_unique_constraint`). The planner uses the twin after the drop.
- `lastPlaces_unique_constraint` stays because it backs a UNIQUE constraint (`DROP INDEX` cannot remove it) and the model declares that unique key.
- `ranking_index` is not unique, backs no constraint, and is a prefix of `places_system_index`. Its scan count only shows that the planner prefers the smaller index. On the copy, only lookups on `playerId` alone use it; without it they read 18 instead of 7 pages (0.08 instead of 0.07 ms). Dropping it saves 62 MB and a write on every ranking place insert.
- None of the 16 new indexes duplicates an index production already has (index list of the copy), and none overlaps with the five indexes of PR #1052, which are not in production yet.
- `Players.sub` has 5 duplicate values among 2,084 filled-in subjects, so `players_sub_idx` is not unique.
- The membership tables have the same pattern (`player_team_index` and `player_club_index` are prefixes of their unique keys), but those indexes are small (2–5 MB) and the tables see few writes, so they stay.

### Connection pool (User Story 2)

| ID | Change | Evidence | Before | After |
| --- | --- | --- | --- | --- |
| P1 | Configure the Sequelize pool (`max`, `min`, `idle`, `acquire`) from config; today it uses the defaults (max 5, min 0, idle 10 s) | S: 103k new connections at 73 ms each; per-row lookups of 20–27 ms on primary keys suggest queueing | 3 bursts of 20 requests × 15 lookups: 15 new connections, request p50 154 ms, wait for a connection p95 103 ms | max 15, min 2, idle 60 s: 14 new connections (first burst only), request p50 58 ms, wait p95 4 ms |

`measurements/pool.js` simulates bursts of API requests with 12 s of quiet in between (longer than the default idle timeout). With the defaults the pool closes its connections between bursts and every burst opens five new ones; requests queue for those five. Locally a new connection costs a few milliseconds; in production it costs 73 ms (SSL), so the gain there is larger than measured here. Each service runs one instance on Render; the pool sizes per service are in the plan.

### Group C: query rewrites (User Story 3)

| ID | Query | Evidence | Fix | Before | After |
| --- | --- | --- | --- | --- | --- |
| C1 | `playerEncounterCompetitions` (dashboard) | S: 10.6k requests, 2.8 s average, 4.4 s p95 | PR #1052 is the base (merged); S2 replaces its query with the variant below | 2,830 ms (heavy), 2,776 ms (median) | PR #1052: 911 / 302 ms; variant: 3.6 / 0.3 ms with A5 and #1052's role indexes (see below) |
| C2 | Enrollment ranking lookup (`DISTINCT ON` in production, `findLatestRankingPlaces` after S3) | S: 1–2 s per call inside `GetClubTeams` (7.8k requests, 1.5 s average) | One indexed top-1 lookup per player (`LATERAL ... LIMIT 1`) instead of reading full histories | 102 players: 59 ms, 26,620 pages (S3: 57 ms, same pages) | 0.5 ms, 511 pages (portable form: 1.3 ms, 1,737 pages) |
| C3 | `encounterCompetitions` resolver | A: always joins games and game players; OR across joined tables | Join games and players only when the filter needs them; player branch as `id IN (subquery)` | The club with the most teams (29), its encounters of the 2025–2026 season filtered on home or away team id: 298 ms, 7,914 joined rows counted | 20 ms, 320 encounters (BAD-414, first part); player calendar 34.7 instead of 48.7 ms per request, `count` 689 instead of 11,590 (second part) |
| C4 | `subEventCompetitions.averageLevel` | A: one query per draw, encounter, game and player on a cache miss | One aggregate query plus one ranking query | Largest sub-event of 2025–2026: 2,023 queries, 544 ms; median 508 queries, 117 ms | 2 queries, 37 ms; median 2 queries, 11.5 ms (BAD-414) |
| C5 | Player search (`players`, `search`) | S: `SearchPlayer` 9.4k requests, p95 456 ms; `Search` p95 495 ms. The frontend already debounces (600 ms) | Conditional: decide after the pool change (US2) is in production. If the search p95 is still well above 200 ms: trigram indexes (`pg_trgm`, 7.6 MB) on first name, last name and member id. About 15k searches a month, so the total gain is small; words shorter than 3 characters do not use the index | Two words: count 92 ms + rows 78 ms, 1,456 pages each; one word: 30 ms | Two words: 0.3 + 0.3 ms, 48 pages; one word: 0.35 ms |

C3, done in BAD-414 (first part): the games join only serves the player calendar's `"$games.players.id$"` filter; the `games` field resolver loads games itself. Without the join, the query measured with the real models on the copy (`findAndCountAll` with `$or: [{ homeTeamId }, { awayTeamId }]` over the 29 teams of the club with the most teams, dates 1 September 2025 – 1 May 2026, ordered by date; the calendars use the same filter for one month) returns the same 320 encounters in 20 instead of 298 ms (warm median of 4). Its `count` is now 320 instead of 7,914, so the count bug (BAD-419) is gone for requests without a games filter. The player calendar kept the join, and with it the wrong count.

C3, second part (BAD-414): the player calendar's `"$games.players.id$"` filter now becomes `id IN (SELECT "linkId" FROM Games JOIN GamePlayerMemberships ...)`, so no request joins games for that filter any more. Measured with the real models on the copy, with the calendar's exact filter (the player's teams, game leader or game player, one month) for the 40 most active players over four months (160 requests): the same encounters in every request, 34.7 instead of 48.7 ms on average, and a `count` of 689 instead of 11,590. Encounters on the same date can come back in a different order; the calendar orders on the date alone, so that order was arbitrary before as well.

C4, done in BAD-414: one query counts the games per player for the whole sub-event, and one more reads the players' current levels; the weighting moved to a pure function (`average-level.ts`). Compared with the old code on the copy for every sub-event of 2025–2026 (72) and 2024–2025 (131): identical results. All 2025–2026 sub-events together go from 40,152 queries (9.5 s) to 139 (0.9 s). The result is cached for a week per sub-event, so the gain shows on a cache miss.

### Group B: one query per row in the API (User Story 4)

| ID | Where | Evidence | Fix | Before | After |
| --- | --- | --- | --- | --- | --- |
| B1 | Encounter field resolvers: location, games, game players, ranking points, encounter change, assemblies (`encounter.resolver.ts`, `game.resolver.ts`) | S: `Encounters` 21.6k requests, 440 ms average; location lookups 20–27 ms each | Request-scoped DataLoaders | `Encounters`, one club month (50 encounters): 1,060 queries, 0.5 s; player calendar (4 encounters): 107 queries | 26 queries, 0.3 s; player calendar 30 queries (BAD-415) |
| B2 | Player rankings in club and team lists (`player.resolver.ts` `rankingPlaces`, `rankingLastPlaces`, `teams`; `PlayerTeamResolver` skips the existing loader) | A; S: `GetClubTeams`, `GetPlayerInfo` | Batch by player ids | `GetClubTeams`, the club with the most teams (29 teams): 320 queries, 0.5–2.1 s; `GetClubPlayers`, same club (1,121 players): 2,257 queries | `GetClubTeams` 202 queries; `GetClubPlayers` 1,136 queries (BAD-415) |
| B3 | `Player.getCurrentRanking` per player in assembly fields | A | Batch lookup; the sort bug is a separate ticket | n/a | No change needed (see below) |
| B4 | `PlayerGames`: games, then players and ranking points per game | A | Same loaders as B1 | `GetPlayerGames`, most active player, one year (100 games): 114 queries with B1 in place | 9 queries (BAD-415) |
| B5 | `RankingSystem` read directly from the database, bypassing the 5-minute cache in `RankingSystemService`: `rankingSystem` and `primaryRankingSystem` (`GetRankingSystem`), the line-up check (`ValidateTeamFormation`), enrollment validation, the line-up export, the average level and the game generation service | S: 69k identical lookups | Route these callers through `RankingSystemService`. The game generation service is one of them, so the sync worker benefits too | `GetPrimaryRankingSystem`: 3 queries; `GetRankingSystem`: 5 | 0 and 0 once the cache is warm (BAD-415) |

Measured for BAD-415 (T006) on the local API against the copy, with the frontend's exact query documents, unauthenticated. Queries are counted as committed transactions of the copy's database (`pg_stat_database.xact_commit`); every separate query of the API is one. `GetPlayerInfo` for the most active player: 17 queries, so not a candidate. Without a logged-in user `assemblies` returns nothing, so in production the `Encounters` numbers before were higher still.

B1, done in BAD-415: one request-scoped loader service (`EncounterListLoaderService`) batches location, games, game players, ranking points, the latest change request, its dates and the assemblies; the game leader and temporary captains go through the existing `PlayerLoaderService`. The loaders are provided by one `LoadersModule`, so a request has one instance of each, shared by the encounter, game and change resolvers. The full GraphQL responses before and after are identical for the club month, the player calendar and `GetClubTeams` (apart from an id the enrollment validation generates per request). These ran without a logged-in user, so the `assemblies` loader was not part of that comparison; it replaces `getAssemblies()` without arguments, which has no filter, order or limit.

B2, done in BAD-415:

- `GetClubTeams`: the line-up players of every entry (`meta.competition.players.player`) went through `Player.findByPk` one by one, about 120 queries for 29 teams; they now use the request's `PlayerLoaderService`. The remaining queries are mostly the enrollment validation (about 177), which already runs once per club and season; what happens inside it is a separate candidate.
- `GetClubPlayers` (the club's players tab): every player's `teams` was a separate query; a new `PlayerTeamsLoaderService` batches it for plain filters on Team's own columns such as `{ season }`, the form the frontend sends; it reads all seasons' memberships of the players and filters the teams in SQL, and the request still went from 0.83 to 0.5 s. `rankingLastPlaces` was already batched.
- `rankingPlaces(take: 1)` without an order (T024a): `ListArgs.toFindOptions` always set `order: []`, which overrode the field's default `rankingDate DESC`, so `take: 1` returned an arbitrary place: on the copy the newest for only 2 of 826 players, the oldest for 253. Fixed: without a client order the field sorts `rankingDate DESC, id DESC`; on the copy all 826 now get their newest place. The correct answer costs more than the arbitrary one (a player's whole history instead of one index lookup; a batched window or `LATERAL` query read 117k pages, about 0.6 s, as there is no `(playerId, rankingDate)` index; with a `systemId` filter, as in the assembly matrix, `ranking_places_system_player_date_idx` keeps the lookup cheap, so only the players tab's query without one is expensive). The players tab does not display the field, so the frontend stops asking for it there instead of batching it; that removes its 1,121 queries. The assembly matrix passes its own order and is unchanged.

The full responses of `Encounters`, `GetClubTeams` and `GetClubPlayers` before and after are identical (apart from the enrollment validation's per-request id).

B5, done in BAD-415 for the API's read queries: `rankingSystem` and `primaryRankingSystem` read through `RankingSystemService` (5-minute cache, already invalidated by the mutations that change a system). The responses are identical. Left as they are: the lookups inside `@badman/backend-assembly`, `@badman/backend-enrollment` and `@badman/backend-encounter-games`, which do not depend on `@badman/backend-ranking`. Wiring that module (and its queues) into them, and into the sync worker that uses the game generation, costs more risk than one fast query per request saves (a share of the 69k in 30 days, under two a minute in total). The line-up export's average level (`apps/api`) keeps its lookup too: one per export request. Two mutations (`team.resolver`, `createPlayer`) also keep their own lookup.

The workers (ranking calculation, ranking sync) update `calculationLastUpdate`, `updateLastUpdate` and `runCurrently` from their own processes, so the API shows those fields up to 5 minutes late; each API instance has its own cache. A read that was in flight during `invalidate()` no longer refills the cache with the old row.

B3, checked in BAD-415: the line-up fields (`titularsPlayers`, `baseTeamPlayers`) already load all players in one query with their last places, so `getCurrentRanking` usually reads what is loaded. Only a player without a last place in the system falls back to one `getRankingPlaces()` query: a handful per line-up at most, and only from the line-up check (`validateAssembly`). No change. On that fallback path the ascending sort returns the player's oldest ranking place (BAD-420); with a last place there is at most one per system, so the sort does not matter.

B4, done in BAD-415: the ranking breakdown's `GetPlayerGames` asks `rankingPoints(where: { systemId })` for every game. The ranking-points loader now also batches a plain filter, keyed on the filter (`isPlainFilter` in `dataloader-helpers.ts`, shared with the teams loader); an operator, order or paging keep the per-game query, and a filter whose query fails only fails its own fields (`batchByFilter`). Same response, 114 → 9 queries for 100 games (game players were already batched by B1; on `feat/refactor` the before is higher).

### Group D: sync worker (User Story 5)

| ID | Where | Evidence | Fix | Before | After |
| --- | --- | --- | --- | --- | --- |
| D1 | `runParallel` (`packages/utils/src/lib/run-parallel.ts`) receives promises that already run, so it limits nothing | A (confirmed in code) | Take functions, limit with a fixed concurrency | Every step sends all its queries at once over the one transaction connection (pg deprecation warning); per-query times add up to 3,314 s against 12.9 s wall time, so each query mostly waits in that queue | Tasks start at most 10 at a time per call. After D3: summed query time 2,251 s → 90 s; in the standing step fewer encounters fetch a team before another one has put it in the cache (818 → 501 queries); whole sync 20,641 → 20,324 queries, 9.6 → 9.1 s. Same rows written. The entry step now really handles one draw at a time (its limit of 1 did nothing before); with real Visual latency and an empty cache that step takes longer, which the harness cannot show |
| D2 | Game generation runs for every encounter on every sync and rewrites game players | A; S (API side): 73k single-row inserts into `GamePlayerMemberships`, most from `CreateTeamFormation` (`createAssembly`), the rest from `GenerateEncounterGames` | Rewrite only the slots whose players changed, insert with `bulkCreate`, and look up the players' rankings in one query (helps the API and the sync worker); skipping whole encounters without changes was not needed: an unchanged encounter now costs a few reads and no writes | Game step: 15,297 queries, 6.1 s. 882 game players deleted and re-inserted with nothing changed (878 single-row inserts plus one bulk insert). Game generation also reads 878 `RankingLastPlaces` and 577 `RankingSystems` (B5 moves the latter to the cache) | Game generation compares the stored memberships with the assembly and rewrites only the slots that differ, with one lookup of the players' places, one delete and one bulk insert per encounter; it returns the games instead of reading them again, and the sync reuses them. After D4: game step 7,652 → 4,019 queries and 3.5 → 2.4 s; whole sync 12,679 → 9,046 queries, 6.7 → 5.6 s. Same rows written. The 882 rows still churn: for 408 unplayed games of past, unfinished encounters, generation writes the assembly players and the merge deletes them again in the same sync, because Visual lists no players for those games |
| D3 | Game points are recalculated for every game of the event on every sync, one row at a time | A | Only changed games; `bulkCreate` with `updateOnDuplicate` | Point step: 16,409 queries, 5.6 s, 12,258 ranking point updates with nothing changed. Cause: `differenceInLevel` is `DECIMAL`, which pg returns as a string, so the `!==` check in `createRankingPointforGame` is always true | Comparison fixed (numbers, not strings): point step 4,151 queries, 2.2 s, 0 updates; whole sync 20,641 queries, 9.6 s. Then the point step passes the points it already loaded with the games instead of reading them per game. After D5: point step 4,151 → 60 queries and 1.9 → 1.2 s; whole sync 8,164 → 4,073 queries, 5.1 → 4.4 s. Same rows written. `bulkCreate` was not needed: with nothing changed there are no writes left |
| D4 | Game players' ranking lookups run before the "already has a winner" check | A | Check first; one lookup per encounter | 7,646 `RankingPlaces` lookups in the game step: `_createGamePlayers` looks up every player of every synced game, before the check whether the game already had a winner | Winner checked first; the remaining lookups use `findLatestRankingPlaces`, one query per encounter and play date. After D1: `RankingPlaces` lookups 7,646 → 1, game step 15,297 → 7,652 queries and 6.1 → 3.5 s; whole sync 20,324 → 12,679 queries, 9.1 → 6.7 s. Same rows written; with nothing changed the rewrite path runs for one encounter only, so the unit tests carry the equivalence of the stored levels |
| D5 | Game hooks recompute the encounter score once per game | A | Recompute once per encounter | Each of the 504 game updates fires the encounter score hook | The sync's merge saves games without hooks and recalculates the score once per encounter with saved games, on a fresh copy of the encounter and under the hook's own condition (encounter not finished). After D2: game step 4,019 → 3,137 queries and 2.4 → 2.0 s; whole sync 9,046 → 8,164 queries, 5.6 → 5.1 s. Same row counts and the same 2 score rewrites; the standings keep using the encounter step's score, as before. Game saves in the API keep the hook |
| D6 | One transaction per event, including HTTP calls to Visual | A | Fetch first, write in short transactions. Decided (2026-12-03): fetch first, keep one transaction per event, so a failed sync still leaves nothing half-written | With every fake Visual call taking 50 ms (harness option): 455 Visual calls while the transaction is open, transaction open 8.6 s. Real Visual allows 15 requests per second, so uncached calls kept the transaction open longer than that | The sync fetches what the steps ask for before the transaction opens (`visual-prefetch.ts`, same arguments as the steps; a call it did not foresee still goes to Visual). With 50 ms per call: 0 Visual calls in the transaction, open 8.6 → 4.6 s; the prefetch itself takes 2.5 s (437 responses, 10 at a time). Without latency nothing changes (4,073 queries). Same rows written. `getTeam` (entries before the season starts) is left to the live fallback |

**Harness.** The "Before" column comes from `competition-sync.harness.integration.spec.ts` in the sync worker (`apps/worker/sync/src/app/processors/sync-events/competition-sync/__tests__/`). It runs one competition event sync on a throwaway clone of the production copy, with Visual responses generated from the event's own rows, so the sync sees "nothing changed in Visual", and rolls back afterwards. Event: WVBF Competitie 2025-2026 (13 sub-events, 19 draws, 576 encounters, 4,609 games), with the BAD-412 indexes on the clone. **One sync: 32,899 queries, 12.9 s.** The fake matches the database: apart from the event's `lastSync`, nothing is written in the event, sub-event, draw, entry and encounter steps. Without the BAD-412 indexes the same sync takes 50 s, because the standing step scans `Standings` and `Entries` (36 s instead of 0.9 s).

The game generation service (`@badman/backend-encounter-games`) is shared by the sync worker and the API. The workers send no traces, so the Sentry numbers for D2 come from the API mutations. Saving a line-up rewrites the game players of every unplayed game, one row and one ranking lookup at a time, so the per-slot diff and the bulk insert also speed up a request users wait on. The `RankingSystem` lookups Sentry shows (first listed here as D7) all come from API operations, so they moved to B5.

### Group E: ranking workers (User Story 6)

| ID | Where | Evidence | Fix | Before | After |
| --- | --- | --- | --- | --- | --- |
| E1 | `RankingPlace` after-create hook updates last places per row | A | One upsert per chunk | Storing a new weekly publication (8,113 players and 20 new ones): the hook makes 24,416 queries (per player a SAVEPOINT, a SELECT and an UPDATE), 8.3 s of query time, 11.3 s. Storing the same publication again: 16,303 queries, 7.1 s | The hook reads the chunk's last places once and writes the rows that change with one upsert on player and system, which applies the date and empty-value rules again in the database. New weekly publication: 24,416 → 34 queries, 8.3 → 1.6 s of query time, 11.3 → 2.4 s. Stored again: 16,303 → 19 queries, 7.1 → 1.6 s. The last places end up exactly the same (fingerprint of all 50,381 rows by member id, both modes) |
| E2 | Places calculation fetches a player's games three to six times | A | Fetch once, split in memory | | |
| E3 | Points calculation: one job per game, about seven queries each | A | Skip the lookup after the window was cleared; bulk insert | | |
| E4 | Ranking sync matches players with `Array.find` per row | A | Map by member id | Storing a new weekly publication, apart from the hook and the sync's fixed pauses: 84 queries with 2.0 s of query time, but 7.7 s in all | Players are looked up in a map by member id, built once per category; the first player with a member id still wins. After E1: publication step 7.0 → 2.9 s, with the same queries and rows |

**Ranking harness.** The group E "Before" values come from `ranking-publication.harness.integration.spec.ts` in the sync worker (`apps/worker/sync/src/app/processors/sync-ranking/__tests__/`). It rebuilds the latest publication of the primary system on a throwaway clone of the production copy (8,113 players, 2026-11-22, plus 20 players Badman does not know yet) as fake Visual responses and stores it the way the ranking sync does, by default as a new publication one week later, in a transaction that is rolled back. The sync pauses on purpose (100 ms per category, 1 s between chunks of 500 places); the report leaves those out.

## PR #1052 check (C1)

**Same answers**: old and new query for 333 players on the copy (150 game players, 40 game leaders, 40 temporary captains, 40 team captains, 40 players in several teams, the 10 players with the most games, 20 random players; a player in two groups counts once). 303 players have results, 29,871 rows in total. **Old and new return exactly the same rows for every player.** No team membership in production has an end date, so the membership condition only checks the start date in practice.

**Speed** (`measurements/c1-dashboard.sql`; "heavy" = the most active competition player since 2025-09-01, "median" = the median one; warm median of 4 runs):

| Version | Indexes | Heavy | Median |
| --- | --- | --- | --- |
| Old (production today) | today's | 2,830 ms, 3.1M pages | 2,776 ms, 3.1M pages |
| PR #1052 | today's | 1,330 ms, 2.2M pages | 870 ms, 1.6M pages |
| PR #1052 | + its 5 indexes | 911 ms, 1.7M pages | 302 ms, 563k pages |
| Variant | today's | 48 ms, 16k pages | 38 ms, 5.8k pages |
| Variant | + `EncounterCompetitions (homeTeamId, date)`, `(awayTeamId, date)` (A5) | 17 ms, 8.7k pages | 13 ms, 2.4k pages |
| Variant | + A5 + the four role indexes of PR #1052 | 3.6 ms, 6.7k pages | 0.3 ms, 437 pages |

PR #1052 still starts its game-player branch from all ~70k completed encounters and filters on the player afterwards, so its time grows with the whole table. The **variant** collects the player's own encounters first (each branch through an index), then checks "exactly 8 completed games" for those candidates only. It returns the same rows as PR #1052 for all 333 players. It does not need the partial `Games` index from PR #1052; the count per candidate uses the existing `game_parent_index`.

**Done in BAD-414**: the resolver now sends the variant. On a clone of the copy with every migration applied (#1052, BAD-412, and the drop of `games_completed_competition_idx`): 3.9 ms (heavy) and 0.34 ms (median). On the same clone the query from before PR #1052 takes 1.7 s, and PR #1052's query 284 / 261 ms (with A5, without its partial index). Same answers, checked again with the exact SQL of the resolver: 18,697 rows for 125 players (the most active game players, game leaders, captains and team members, plus random players), identical to PR #1052.

## Enrollment ranking lookup (C2)

Measured with `measurements/c2-ranking-lookup.sql`: the 102 players of the club with the most teams in the newest season, primary system, on or before 10 June 2026.

The production row uses today's bound (`<= 10 June 00:00` in Brussels); the other rows use the S3 bound (all of 10 June in Brussels). Publications are stored at midnight Brussels time, so both bounds pick the same places (checked for S3 in PR #1180), and the timings compare like for like. Badminton Vlaanderen has since confirmed 7 May as the enrollment reference date (BAD-401). That changes the date, not the shape of the lookup or its gain.

| Version | Time | Pages |
| --- | --- | --- |
| Production (`DISTINCT ON`) | 59 ms | 26,620 |
| S3 `findLatestRankingPlaces` (`ROW_NUMBER`) | 57 ms | 26,620 |
| `LATERAL ... ORDER BY "rankingDate" DESC LIMIT 1` per player | 0.5 ms | 511 |
| Portable form (correlated subquery per player; also runs on SQLite) | 1.3 ms | 1,737 |

`DISTINCT ON` and `ROW_NUMBER` read every place of every player before the date (26k pages, 208 MB). Hypothesis, to confirm with the production measurement after deploy: on the production server that does not stay cached next to everything else in 256 MB of shared buffers (plus whatever the OS page cache holds), so much of it comes from disk, which would explain the 1–2 s in Sentry against 59 ms on a warm laptop. The per-player top-1 reads only the rows it returns.

**Same answers**: for the 12,751 players of the 30 largest clubs, the `LATERAL` form returns exactly the same rows as `ROW_NUMBER`. A player has at most one place per date per system, so there are no ties. Checked again for BAD-414 with the query `findLatestRankingPlaces` now sends, in the shapes its callers use: on or before 10 June 2026 (11,259 places), and the line-up month with update publications only for May 2026 (2,252) and May 2025 (7,419). No differences.

**Done in BAD-414**: `findLatestRankingPlaces` uses the `LATERAL` form on Postgres and keeps `ROW_NUMBER()` on SQLite for the unit specs. The ranking integration specs (enrollment index, line-up lookups, sync worker entries) pass on Postgres with it.

## Production after deploy

*Filled in when fixes reach production.*
