# Enrollment rules

When clubs can enroll teams, what Badman checks when they do, and the errors a client gets. Source: Badminton Vlaanderen regulations, <https://badminton.vlaanderen/reglementen/> (C320 Competitiereglement Vlaamse en Provinciale competities; C925 transfers; C950 loans), and the answers of Badminton Vlaanderen in the session 1 tickets (BAD-397 to BAD-400).

## Enrollment period

From C320 art. 21§1 and 22§1, confirmed by Badminton Vlaanderen (BAD-399):

- The deadline is the same for all six competitions of Badminton Vlaanderen (Liga, PBA, PBO, Limburg, VVBBC and WVBF): 22 May, 23:59 Belgian time.
- After the deadline a club can change nothing. Late changes (a player, the captain, adding or removing a team, the playing day, time or location) go by mail; Badminton Vlaanderen enters them itself. There is no hard end date for these changes.

In Badman the period comes from the `enrollment` admin setting (`updateAdminSetting`, claim `change:enrollment`), so Badminton Vlaanderen can move it without a deploy:

- `startDate` and `endDate` are calendar days in Brussels. The enrollment opens at midnight at the start of `startDate` and closes at midnight after `endDate`. With `endDate` 22 May, the last moment is 22 May 23:59:59.
- Without the setting, or with `enabled` off, the enrollment is closed. A missing date leaves that side open.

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

In Badman ([`player-club.rule.ts`](../packages/backend-competition/enrollment/src/services/validate/rules/player-club.rule.ts)):

- The check moment is midday on 1 July of the season, Brussels time (`membershipCheckInstant`), when transfers and loans have taken effect. Midday because not every membership is stored at midnight in Brussels ([tech debt](tech-debt.md)): at midday a membership that starts on 1 July counts and one that ends on 30 June does not, stored either way.
- Only confirmed memberships count. The transfer and loan uploads (`POST /api/v1/competition/transfer-loan/process`) create or confirm them, and so does a ranking upload that updates clubs. A membership a club enters itself (with `submitEnrollment` `transfers`/`loans`, or by adding a player to the club) stays unconfirmed unless the user has `change:transfer`, and does not count until an upload confirms it. The `loans`/`transfers` lists of the `enrollmentValidation` query are ignored.
- A confirmed loan active on 1 July replaces the player's other memberships for that season: the player counts for the borrowing club only.
- The transfer upload creates the new membership from 1 July 00:00 Brussels time, or confirms the one the club entered and moves its start there. It ends the confirmed memberships at other clubs that started before, on 30 June 23:59:59.999 Brussels time (`membershipWindow(season - 1).end`).
- The loan upload keeps one loan per player per season, the loans that start between 1 July and 30 June: it confirms the loan to the club on the list or moves another one there, gives it the dates of the season in Brussels time, and removes the other loans of that season.
