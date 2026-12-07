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
