# Line-up rules: blocking or reporting

What Badman does when a line-up breaks a rule, and the error a client gets. Source: C320 Competitiereglement Vlaamse en Provinciale competities (art. 47, 57§2, 80§6, <https://badminton.vlaanderen/reglementen/>), and the answers of Badminton Vlaanderen in BAD-452 (S4-V1, S4-V2).

## Badminton Vlaanderen's choice

For each line-up check Badminton Vlaanderen chose to block saving or to report the error on the line-up form (S4-V1). Most checks block, with one condition: Badman's data (memberships, rankings, gender) must be reliable first, because a club that is in order must never be blocked. So every rule starts as reporting only, and Badminton Vlaanderen makes a rule blocking once it trusts the data that rule needs.

| | Check | Rule | Can block |
| --- | --- | --- | --- |
| a | Player is a competition player (art. 44) | `PlayerCompStatusRule` | Yes |
| b | Player is a member of the club (art. 44, C925, C950) | `PlayerClubRule` | Not yet: only warns until memberships come from Twizzit ([tech debt](tech-debt.md), BAD-453) |
| c | A titular is not a base player of a team in the same or a higher division (art. 51§6) | `TeamClubBaseRule` (errors) | Yes |
| d | The same for a substitute | `TeamClubBaseRule` (warnings) | No: a substitute only breaks the rule by playing (S4-V5, S4-V26) |
| e | Player not stronger than the division allows (art. 25§6, 51§6) | `PlayerMinLevelRule` | Yes |
| f | Titular index not below the base index, or for team 1 the division's lower limit (art. 51§6-§7) | `TeamBaseIndexRule`, `TeamSubeventIndexRule` | Yes |
| g | Order of the singles and doubles (art. 52§7-§9) | `PlayerOrderRule` | Yes |
| h | Player in too many games (art. 52§6, 52§8) | `PlayerMaxGamesRule` | Yes |
| i | Player of the wrong gender (art. 50§2) | `PlayerGenderRule` | Yes |
| | Two matches between the same pairs (art. 75§5) | `SamePairsRule` | No: the referee swaps the pairs |
| j | Every match has its players (S4-V7) | `TeamCompleteRule` | No: only warns. Each missing titular counts 24 points in the titular index, 36 in mixed |
| k | At most 4 substitutes, of the team's gender; in a mixed team at most 2 men and 2 women (S4-V8) | `TeamSubstitutesRule` | Yes |
| | A substitute stronger than every titular they could replace (S4-V8) | `PlayerSubstituteLevelRule` | No: only warns |
| l | A player on two line-ups of the club on one day (art. 53§5): an error with less than 2h30 between the start times, a warning from 2h30 (S4-V8) | `PlayerOtherLineUpRule` (errors) | Yes, but it reports only until Badminton Vlaanderen chooses otherwise (S4-V27) |

`SamePairsRule` and `PlayerOtherLineUpRule` read other saved line-ups: the opponent's, and the club's other line-ups that day. Their findings name players on those line-ups, so they only run when the caller is on the team's own side under the [line-up visibility rule](lineup-visibility-rules.md). For other callers, and for the PDF, they find nothing.

## How it works

Each rule has a row in `system.Rules` (group `team-assembly`). Users with `edit:competition` read the rules with the `lineUpRules` query and change them with `updateLineUpRule`:

- `activated`: the rule runs for every club.
- `blocking`: the rule's errors refuse the line-up. Off by default. Refused for a rule that cannot block (`canBlock` false), with `BAD_USER_INPUT` on `blocking`.
- `notBlockingForClubs`: clubs for which a blocking rule only reports its errors. Badminton Vlaanderen lifts a block for one club this way while it corrects that club's data (S4-V22). The captain cannot lift a block.
- `deactivatedForClubs`: clubs for which the rule does not run at all. Since BAD-452 this also works for an active rule; before, it only applied to rules switched off for everyone.

Club ids in `notBlockingForClubs` and `deactivatedForClubs` are deduplicated. A club id that is not a UUID gives `BAD_USER_INPUT`; one of a club that does not exist gives `CLUB_NOT_FOUND`, with the `field` and the missing `clubIds`. An unknown rule gives `NOT_FOUND`. The change is written in one transaction that locks the rule's row, together with a log entry (`LineUpRuleChanged`) holding the user, the rule and its settings before and after.

A rule's warnings never block, only its errors. The settings are cached for up to five minutes; the API instance that handles `updateLineUpRule` uses the change at once (a read that started before the change is not cached).

`validateAssembly` reports every error as before. An error of a rule that blocks for the team's club carries `blocking: true`, and the result's `blocked` is true when there is one. `valid` stays false for any error.

`createAssembly` checks the blocking rules before the planned start, for everyone who may save the line-up then (captains, club admins and Badminton Vlaanderen staff), on the line-up as it will be saved: the stored one with the changes of the input. When no rule blocks for the team's club, it does not validate at all. A line-up in a national event gets no C320 errors (BAD-457), so it never blocks. When the check itself fails (for example a missing season, team type or sub-event), the line-up is saved anyway and the failure is logged and reported to Sentry: a problem in Badman's data must not block a club. The check and the save are not one transaction ([tech debt](tech-debt.md)). From the planned start the game leader records what was played (S4-V2, [result entry rules](result-entry-rules.md)), so nothing blocks then; the errors stay visible on the form and the PDF, and the referee does not tick them off.

### `VALIDATION_FAILED`, issue `line-up-rules`

Thrown by `createAssembly` before the planned start when a blocking rule fails. Nothing is written.

| `extensions` key | Content |
| --- | --- |
| `code` | `VALIDATION_FAILED` |
| `issue` | `line-up-rules` |
| `errors` | The errors of the blocking rules, a list of `{ message, params }` with the same i18n keys and parameters as `validateAssembly` |
