# Team player list

Who is on a team's player list and how they get there. Source: the answer of Badminton Vlaanderen on BAD-398 (S1-V6), and the decision on BAD-497 for players taken off a line-up.

## Badminton Vlaanderen's choice

- A team has one player list per season. Regular and backup players are no longer told apart.
- The enrollment asks only the 4 base players and the captain. Base players are not put on the list.
- A player put on a line-up of the team joins the list for that season.
- A player taken off a line-up before the encounter starts is taken off the list again, unless:
  - they are on another line-up of the team this season, also the line-up kept from the start of an encounter that was changed afterwards (BAD-494), or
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

Only `LINEUP` rows are removed when a player leaves a line-up, and each removal gets an audit entry (`RecordDeleted` on the Team with `before: { playerId }`, the saver as actor), like a removal by the club. `addPlayerFromTeam` on a player who came in through a line-up turns the row into `MANUAL` and keeps its `start`, so the player stays.

A player is on a team's list once: `TeamPlayerMemberships` has a unique index on (`playerId`, `teamId`).

The list is updated after the line-up is saved (`syncTeamPlayersFromLineUp` in `packages/backend-graphql/src/resolvers/team/team-player-list.ts`), in its own transaction that first locks the team row, so two saves for one team update the list one after the other. A line-up player whose row was ended (`end`, set by the enrollment before BAD-497) gets the row opened again. When the update fails the line-up stays saved and the error goes to Sentry.

`player.teams` also returns the teams the player captains that season, without a `teamMembership`. On a paged query (`take` / `skip`), or a filter on the membership, it returns only the teams the player is on the list of.

## Older data

The migration `20261223110000-team_player_added_via.js` marks every existing row `MANUAL` and adds the players of the saved line-ups (and line-ups kept from the start) of the latest season with line-ups as `LINEUP`, leaving out deleted teams and players, and opens their ended rows again. `20261223110100-team_player_unique.js` removes duplicate (team, player) rows and adds the unique index. The regular/backup lists of earlier seasons stay as they are and are read as one list. `membershipType` stays in the database and the API (deprecated) until the frontend no longer reads it.
