# Line-up visibility rules

Who may see a team's line-up for a competition encounter, and from when.

**Status: proposed.** Badminton Vlaanderen has not confirmed this rule yet (BAD-485). No regulation text is quoted here because none has been identified.

## Rule

- A game with a result is public, like every other result.
- Until then a team's line-up is visible to:
  - that team: its captain, the temporary captain for the encounter, its players, and anyone in the saved line-up or in the line-up kept from the start (a player on loan, the captain of the day);
  - the team admins of its club (`{clubId}_edit:team`, `{clubId}_enter:results`);
  - global admins (`change-any:encounter`, `edit-any:club`).
- From the planned start of the encounter (`EncounterCompetition.date`) the opposing team and the encounter's game leader see it too. The home side appoints the game leader, so before the start the game leader only sees what their own team membership gives them. This matches the game leader's other line-up rights, which also open at the planned start ([`result-entry-rules.md`](result-entry-rules.md)).
- A caller without a player profile never sees a line-up that has not been played.
- An encounter without a date never reaches the planned start, so the opposing team and the game leader do not see the line-up until the games have a result.

## Where it lives

One file holds the rule: [`lineup-visibility.ts`](../packages/backend-graphql/src/resolvers/event/competition/lineup-visibility.ts). `resolveLineupAccess` decides who, `lineupRevealAt` decides from when. Change the rule there and nowhere else in code, and update this page with it: the file's header only points here.

The lookups are batched per caller and request: every encounter asked for in the same tick shares one query for teams, one for memberships and one for saved line-ups.

## What a caller gets

Queries never fail because of this rule; the hidden part comes back empty.

| Field or query | Caller may not see the line-up |
| --- | --- |
| `EncounterCompetition.assemblies` | Without login: empty list. Logged in: per hidden team only `id`, `teamId`, `isComplete`, `createdAt`, `updatedAt`; the line-up kept from the start (`startAssembly`, `startCaptainId`, `changedAfterStartAt`, `rankingDate`, BAD-494) stays hidden with the rest |
| `Game.players` | Only the players of the sides the caller may see; the game itself is still returned |
| `EncounterCompetition.isPlayerPlayed` | `false` while the player is only in a game without a result |
| `Player.games` | Games without a result are left out, except for the player themself |
| `games` with a filter on players | Games without a result are left out |
| `encounterCompetitions` with a filter on game players | The filter matches played games only, for every caller |
| `validateAssembly`, and the blocking check in `createAssembly` | The checks that read other saved line-ups (pairs that meet the opponent twice, players on another line-up of the club that day) only run for a caller on the team's own side (`getOwnSideAccess`): its team, the team admins of its club and global admins, before and after the start. The opposing team and the game leader do not count here, and the encounter must be the team's. Other callers get the other checks |
| `pdf/assembly/team` | Without those two checks |

A new read path that returns the players of a game, or filters on them, must go through the same file.
