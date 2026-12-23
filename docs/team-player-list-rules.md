# Team player list

Who is on a team's player list and how they get there. Source: the answer of Badminton Vlaanderen on BAD-398 (S1-V6), and the decision on BAD-497 for players taken off a line-up.

## Badminton Vlaanderen's choice

- A team has one player list per season. Regular and backup players are no longer told apart.
- The enrollment asks only the 4 base players and the captain. Base players are not put on the list.
- A player put on a line-up of the team joins the list for that season.
- A player taken off a line-up before the encounter starts is taken off the list again, unless:
  - they are on another line-up of the team this season, or
  - the club put them on the list itself.
- After the encounter has started, changing the line-up never takes anyone off the list: the player has played, or was meant to.
- The club adds and removes players itself through the team's edit screen.
- The captain always sees the team, also when not on the list.

## How it works

A team row is per season (`Teams.season`), so the list of one season is the `TeamPlayerMemberships` rows of that team.

`TeamPlayerMemberships.addedVia` records how a player joined:

| `addedVia` | Set by |
| --- | --- |
| `LINEUP` | saving a line-up (`createAssembly`), for a player not yet on the list |
| `MANUAL` | the club: `createTeam`, `updateTeam`, `addPlayerFromTeam`; and every row from before BAD-497 |

Only `LINEUP` rows are removed when a player leaves a line-up. `addPlayerFromTeam` on a player who came in through a line-up turns the row into `MANUAL`, so the player stays.

The list is updated after the line-up is saved (`syncTeamPlayersFromLineUp` in `packages/backend-graphql/src/resolvers/team/team-player-list.ts`). When that update fails the line-up stays saved and the error goes to Sentry.

`player.teams` also returns the teams the player captains that season, without a `teamMembership`, when it is asked without order or paging (the form player lists and the profile use).

## Older data

The migration `20261223110000-team_player_added_via.js` marks every existing row `MANUAL` and adds the players of the saved line-ups of the latest season with line-ups as `LINEUP`. The regular/backup lists of earlier seasons stay as they are and are read as one list. `membershipType` stays in the database and the API (deprecated) until the frontend no longer reads it.
