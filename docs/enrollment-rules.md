# Enrollment rules

When clubs can enroll teams, what Badman checks when they do, and the errors a client gets. Source: Badminton Vlaanderen regulations, <https://badminton.vlaanderen/reglementen/> (C320 Competitiereglement Vlaamse en Provinciale competities; C925 transfers; C950 loans), and the answers of Badminton Vlaanderen in the session 1 tickets (BAD-397 to BAD-400).

## Enrollment period

From C320 art. 21§1 and 22§1, confirmed by Badminton Vlaanderen (BAD-399):

- The deadline is the same for all six competitions of Badminton Vlaanderen (Liga, PBA, PBO, Limburg, VVBBC and WVBF): 22 May, 23:59 Belgian time.
- After the deadline a club can change nothing. Late changes (a player, the captain, adding or removing a team, the playing day, time or location) go by mail; Badminton Vlaanderen enters them itself. There is no hard end date for these changes.

In Badman the period comes from the `enrollment` admin setting (`updateAdminSetting`, claim `change:enrollment`), so Badminton Vlaanderen can move it without a deploy:

- `startDate` and `endDate` are calendar days in Brussels. The enrollment opens at midnight at the start of `startDate` and closes at midnight after `endDate`. With `endDate` 22 May, the last moment is 22 May 23:59:59.
- The switch (`enabled`, "Inschrijving Open") opens the enrollment whatever the dates. With the switch off the dates decide, and a missing date leaves that side open. With the switch off and no dates, or without the setting, the enrollment is closed. This is how admins use the setting and how the frontend reads it (decided 2026-12-07). To enforce the deadline, leave the switch off.

Every way of creating teams or enrollments checks the same period: `submitEnrollment`, `createTeam`, `createTeams` and `createEnrollment` ([`enrollment-window.ts`](../packages/backend-graphql/src/resolvers/event/competition/enrollment-window.ts)). Badminton Vlaanderen staff are not bound by it: users with `change:enrollment`, `edit:competition` or `edit-any:club`.

Not checked yet: changing or deleting a team or its base players after the deadline (`updateTeam`, `deleteTeam(s)`, `addBasePlayerForSubEvent`, `removeBasePlayerForSubEvent`, `updateTeamPlayerMembership`). Those mutations are also used during the season, so the rule for them needs its own decision.

### `ENROLLMENT_CLOSED`

Thrown before anything is written when a user without one of those claims tries to create a team or an enrollment outside the period. `submitEnrollment` checks the club permission first (`PERMISSION_DENIED`); the other mutations check the period first.

| `extensions` key | Content |
| --- | --- |
| `code` | `ENROLLMENT_CLOSED` |
| `opensAt` | ISO instant the enrollment opens (midnight in Brussels of `startDate`), or `null` |
| `closesAt` | ISO instant the enrollment closes (midnight in Brussels after `endDate`), or `null` |

## Club membership

A player must be a member of the club, or be loaned to it, to play for it (C320 art. 44, C925, C950). Badminton Vlaanderen (BAD-400):

- Only the transfers and loans on Badminton Vlaanderen's own list count. Badminton Vlaanderen enters them before the enrollment opens, so a club no longer needs to enter them itself.
- A transfer takes effect on 1 July. The membership at the old club ends on 30 June.
- A loaned player plays competition for the borrowing club only, and can be loaned to one club per season.

In Badman ([`player-club.rule.ts`](../packages/backend-competition/enrollment/src/services/validate/rules/player-club.rule.ts); which memberships count is `membershipsToPlayFor` in [`club-player-membership.model.ts`](../packages/backend-database/src/models/club-player-membership.model.ts), shared with the line-up check):

- The check moment is midday on 1 July of the season, Brussels time (`membershipCheckInstant`), when transfers and loans have taken effect. Midday because not every membership is stored at midnight in Brussels ([tech debt](tech-debt.md)): at midday a membership that starts on 1 July counts and one that ends on 30 June does not, stored either way.
- Only confirmed memberships count. The transfer and loan uploads (`POST /api/v1/competition/transfer-loan/process`) create or confirm them, and so does a ranking upload that updates clubs. A membership a club enters itself (with `submitEnrollment` `transfers`/`loans`, or by adding a player to the club) stays unconfirmed unless the user has `change:transfer`, and does not count until an upload confirms it. The `loans`/`transfers` lists of the `enrollmentValidation` query are ignored.
- A confirmed loan active on 1 July replaces the player's other memberships for that season: the player counts for the borrowing club only.
- The transfer upload creates the new membership from 1 July 00:00 Brussels time, or confirms the one the club entered and moves its start there. It ends the confirmed memberships at other clubs that started before, on 30 June 23:59:59.999 Brussels time (`membershipWindow(season - 1).end`).
- The line-up check uses the same memberships, on the day of the encounter (Badminton Vlaanderen, S1-V12), for titulars and substitutes. It warns for a player who is not a member of the team's club then, or who is loaned to another club (S1-V7), and does not block (BAD-460, [tech debt](tech-debt.md)).
- The loan upload keeps one loan per player per season, the loans that start between 1 July and 30 June: it confirms the loan to the club on the list or moves another one there, gives it the dates of the season in Brussels time, and removes the other loans of that season.

## Team index

The team index of a team is the sum of the sum indexes of its four base players (C320 art. 51§3–§4): single and double for a men's or women's team, single, double and mixed doubles for a mixed team (two men and two women, art. 50§2). Badman calculates it in one place, `baseTeamIndex` in `@badman/utils`, used by enrollment, the entries and the sync of entries; the line-up export shows the same enrollment levels (BAD-401).

- The levels come from the enrollment ranking (C320 art. 51§1): the newest update publication of the primary ranking system up to and including 7 May of the season (`findEnrollmentLevels`, see [season dates](season-dates.md)).
- The levels follow `competitionLevels` in `@badman/utils`, the one rule for every competition level in Badman (BAD-408): a player without a ranking, new or foreign, counts at the lowest level, 12 (C700 art. 707.3; Badminton Vlaanderen, S2-V2 and S3-V18). A discipline missing from the publication gets the player's best level plus two, never weaker than 12, and no discipline is more than two levels weaker than the best one (C700 art. 712; S3-V17). `enrollmentLevels`, the enrollment rule on the division's maximum level and `getRankingProtected` (the sync of games, GraphQL, and Badman's own points and places calculation) use it. A player created by hand (`createPlayer`) gets it too: levels that are more than two apart are brought within two of the best one. Badminton Vlaanderen has no single answer for a player who stopped a discipline (S3-V3). The federation's publications never have more than two levels between disciplines, so on them this only fills in missing disciplines, which over half of a publication's rows have.
- No index without four base players. There is no penalty for a missing player: Badminton Vlaanderen requires four base players and only calculates and shows the index once they are given (BAD-401, 2026-11-27). Rules a and b below block such a team; the index rules skip it.
- Each base player on an entry records per discipline where its level comes from (`levelSource`, not in GraphQL). A level from the enrollment ranking (`ranking`) is refreshed from it whenever the entry is recalculated, so levels stored before the May evaluation was synced still move to it. A level Badminton Vlaanderen changes with `updatePlayerMetaForSubEvent` becomes a `correction` and stays when the team changes later or the club submits again (question S2-V18); saving a level unchanged does not make it one. Levels stored before BAD-401 (no source) stay as well. A missing level, -1 (the placeholder that forces a recalculation) or a level beyond 12 comes from the enrollment ranking (`keepStoredLevels`, `mergeBaseLevels`).
- When `updatePlayerMetaForSubEvent` cannot look up the enrollment levels (for example a base player that no longer exists), the correction still saves: the stored levels stay and the team index is calculated from them.
- The sync of entries follows the same rule for the base players Visual has, and recalculates the team index from them.
- The `enrollmentValidation` query calculates the index from the enrollment ranking only: a correction on an existing entry does not show there.
- Exports show the team index after the team name, or only the name when the team has none.

## Division limits

Each division has a lower and an upper limit for the base index (C320 art. 25, Bijlage 1). `TeamSubeventIndexRule` checks them on enrollment, with the answers of Badminton Vlaanderen (BAD-402, 2026-11-27):

- The limits belong to the division: 1e provinciale heren Antwerpen (32–48) takes a team with index 32 and one with 48 (S2-V7).
- Where the limits of two divisions overlap, the team fits both and the club chooses; the commission can change it afterwards (S2-V8).
- Promotion and relegation take priority over the limits, in both directions (art. 25§5, S2-V5). The rule skips a team that was promoted last season and enrolls in a higher division, or was relegated and enrolls in a lower one. `enrollmentValidation` reports `divisionLimitsExempt: true` for it, so clients show a lock instead of an error. A riser that stays in its division, or a faller that enrolls higher, keeps the limits.
- A limit that is missing or 0 is not checked. National and untyped events have none.
- A team that stays in its division keeps it whatever its index (art. 25§1). How Badman tells such a team apart from a new one is still open (S2-V4), so the rule warns instead of blocking until then.

The line-up check (`TeamSubeventIndexRule` in the assembly package) applies the lower limit to team 1 only: its line-up may not be stronger than the lower limit (art. 51§6), or than its base index when that is stronger (art. 51§7), promoted, relegated or not (S2-V15). Example: team 1 in 2e provinciale heren (44–60) with base index 40 may line up with 40, not 39. When the base index is the limit, the error is `team-to-strong-base` instead of `team-to-strong`, with `baseIndex` and the division's `divisionMinIndex`. A division without a lower limit is not checked. Other teams may not line up stronger than their base index. The titular index of a line-up and who may play use the May ranking, the same enrollment ranking as the base index; the order of the players uses the ranking on the playing date (BAD-407, see [`season-dates.md`](season-dates.md)).

## Promotion and relegation

C320 art. 31 decides which teams rise and fall, with the answers of Badminton Vlaanderen (BAD-403, 2026-11-27):

- The commission sets the number of risers and fallers per series when it draws up the series (art. 31§4, S2-V11). The usual pattern is one riser per series; the division above then has as many fallers as risers come up from below, spread over its series; the highest division has no risers and the lowest no fallers; sometimes two teams per series rise. Badman stores the numbers per draw (`risers`, `fallers`). Users with the `edit:competition` permission edit them with `updateDrawCompetition`, which marks the standings again. A new draw gets one riser and one faller, and none of the latter in the lowest provincial division; migration `20261207100000` does the same for the existing draws from season 2026. The other numbers are the commission's to set.
- The sync and `updateDrawCompetition` mark the standings through `promotionFlags` (`@badman/utils`): the first `risers` teams rise, the last `fallers` teams fall, and a team is never both (rising wins in a series that is too small).
- A team moves exactly one division (art. 31§2-§3, S2-V12). `TeamRiserFallerRule` checks that on enrollment with `divisionsMoved` (`@badman/utils`): within a competition one level; between competitions from 1e provinciale to the lowest Liga division and back. It does not check a faller from the lowest division (there is none lower), a move to or from a division without a level or competition type (national, untyped events), or a team that changed its kind (for example mixed to men). The rule warns on submit, because the commission may still place a team elsewhere (art. 25§2).
- Comparing teams across series of one division (art. 31§1) is not in Badman.

## Team numbering

C320 art. 22§3 numbers a club's teams per kind (men, women, mixed) from the highest division down, with national, Liga and provincial competition as one whole. The answers of Badminton Vlaanderen (BAD-404, 2026-11-27):

- In the same division the stronger team (lower base index) gets the lower number, and there are no gaps: when a team drops out, the others move up (S2-V14). Example: two men's teams in 2e provinciale with base index 50 and 46 become 1H (46) and 2H (50).
- National competition is mixed only, so the club's national teams come first in the mixed numbering (S2-V13). Example: a national team, a mixed team in 2e Liga and one in 1e provinciale become 1, 2G and 3G.

Clubs enroll their national teams in the wizard as mixed teams in the national competition, whose divisions have no level. The wizard numbers the teams it submits (`recalculateTeamNumbers` in the frontend) by the order of the division, then by base index. That order is the division's `levelWithModifier`, except that a national division gets 0 (first). A division without a level or in an event without a competition type (youth, recreational) has no order and is numbered last; its `levelWithModifier` is 0 as well, so the wizard looks at the competition type and does not use 0 for it. `TeamOrderRule` does not compare the base index of such a team with a team in a typed division. `TeamOrderRule` checks the same order on enrollment and warns, because Badminton Vlaanderen may still renumber (BAD-424); `isFirstHigher` puts a national division above every Liga and provincial one.

Not in Badman yet:

- A national team's name without the letter, and just the club's name for a club with one national team (S2-V13). National teams are stored as mixed teams in a national event; teams of type `NATIONAL` are something else (the sync gives that type to names without a letter, such as youth and recreational teams). How to recognise and name national teams needs a decision first.
- An order between the national divisions. The divisions of the national competition (Division 1, Division 2) have no level, so a team in Division 2 with a stronger base index is numbered before a team in Division 1, and `TeamOrderRule` treats them as one division. Fixing this needs a level on the national divisions.
- Renumbering after a withdrawal (art. 23§6) and an admin override (BAD-424).

## Rules on submit

`submitEnrollment` runs the enrollment rules on the submitted teams before it writes anything (BAD-398). Badminton Vlaanderen decided per rule whether a failure blocks the submit or only warns (question S1-V4). Each rule declares this in `onSubmit` ([`rules/`](../packages/backend-competition/enrollment/src/services/validate/rules/)):

| | Rule | Regulation | On submit |
| --- | --- | --- | --- |
| a | Four base players (`TeamMaxBasePlayersRule`; the competition's `amountOfBasePlayers`, else 4) | C320 art. 50§2 | Blocks |
| b | A mixed team has two men and two women as base players (`TeamBaseGenderRule`) | C320 art. 50§2 | Blocks |
| c | Only men in a men's team, only women in a women's team (`PlayerGenderRule`) | C320 art. 50§2 | Blocks |
| d | A base player is a competition player (`PlayerCompStatusRule`) | C320 art. 44 | Warns |
| e | The player may play for the club (`PlayerClubRule`, see [Club membership](#club-membership)) | C320 art. 44, C925, C950 | Warns |
| f | A player is a base player of one team per kind of competition (`PlayerBaseRule`) | C320 art. 50§3 | Blocks |
| g | A base player is not stronger than the division allows, unless an exception was granted (`PlayerMinLevelRule`) | C320 art. 25§6, 51§6 | Warns |

- d and e block once memberships and the competition-player status come from Twizzit. Badman does not sync memberships from Twizzit yet, so they warn.
- g blocks when Badman has a button to request an exception. Until then it warns, and the club requests the exception from Badminton Vlaanderen by mail.
- g cannot see a granted exception on submit yet: `submitEnrollment` has no field for exceptions, so a stronger base player always warns. That has to change before g blocks.
- The rules on the team index, the division limits, risers and fallers, the team order, the sub-event of each player (`PlayerSubEventRule`) and the continuity of the teams (`TeamContinuityRule`) are session 2 (BAD-401 to BAD-404). Until those are decided they warn. A missing sub-event (`TeamSubEventRule`) blocks.
- The blocking rules apply to everyone, Badminton Vlaanderen included. There is no override.
- e checks the memberships Badminton Vlaanderen confirmed. The transfers and loans in the same submit do not change its result (see [Club membership](#club-membership)).

The `enrollmentValidation` query makes no difference between blocking and warning rules: it reports the failures of every rule as `errors` and the rules' own warnings as `warnings`, and leaves the decision to the client. Since BAD-398 rule a also applies to a competition without `amountOfBasePlayers` (four), in this query, in the validation on entries and in the CP export, so clubs see the failure before they submit.

### `VALIDATION_FAILED`, issue `enrollment-rules`

Thrown by `submitEnrollment` when a blocking rule fails. Nothing is written.

| `extensions` key | Content |
| --- | --- |
| `code` | `VALIDATION_FAILED` |
| `issue` | `enrollment-rules` |
| `teams` | One entry per team with blocking failures: `inputIndex` (position in `input.teams`) and `errors`, a list of `{ message, params }` with the same i18n keys and parameters as `enrollmentValidation` |

When no blocking rule fails, the submit goes through. Each team in the result carries in `warnings` (`{ message, params }`) the failures of the warning rules and the warnings of every rule, the blocking ones included (for example a team player who is a base player of a higher team).

`submitEnrollment` also checks that every player exists before it runs the rules: `PLAYER_NOT_FOUND`, with the unknown ids in `playerIds`.
