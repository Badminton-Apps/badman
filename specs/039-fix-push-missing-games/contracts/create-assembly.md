# Contract: game leader rights (`createAssembly`, `updateTempTeamCaptain`) and encounter form behaviour

## Backend: `createAssembly(assembly: AssemblyInput): Assembly`

Who may save the assembly of team T in encounter E:

| Caller | Allowed | Time limit |
| --- | --- | --- |
| Captain of T, or temp captain of T for E | yes (unchanged) | none |
| Holder of `change-any:encounter`, `edit-any:club`, `{T.clubId}_edit:team`, `{T.clubId}_enter:results` | yes (unchanged) | none |
| **Game leader of E** (`E.gameLeaderId`) | **yes (new), for the home and the away team of E** | from `E.date` until 36 hours after `E.date` |
| Anyone else | no | — |

Errors:

| Situation | Error |
| --- | --- |
| Game leader of E, before `E.date`, no other right | `GraphQLError`, `extensions: { code: "ENCOUNTER_NOT_STARTED", encounterId, startsAt }` (new code) |
| Game leader of E, more than 36 hours after `E.date`, no other right | `GraphQLError`, `extensions: { code: "RESULT_EDIT_WINDOW_CLOSED", encounterId, deadline }` (same payload as result corrections, see `docs/result-entry-rules.md`) |
| No right at all | `UnauthorizedException` (unchanged) |
| Team does not play in the encounter | `BadRequestException` (unchanged) |

An encounter without a date has no planned start, so the game leader's period never opens: the save is refused with `ENCOUNTER_NOT_STARTED` and `startsAt: null`.

Rights are evaluated in the order of the table: a game leader who is also captain of T is not subject to the period for T.

The start bound is the moment from which the app lets the encounter form be opened (planned start reached). The app also requires the same calendar day to open the form; the backend does not, so corrections stay possible until the 36 hours are over.

Nothing else about the mutation changes (input, return type, game regeneration after save).

## Backend: `updateTempTeamCaptain`

The game leader of E may set a temporary captain for either team only from `E.date` until 36 hours after `E.date` (today: no time limit). Same two errors as above. Captains, the current temporary captain and holders of `change-any:encounter` or `{clubId}_enter:results` are unchanged.

## Frontend (`badman-frontend`): game dialog

When the players of a game were changed and the dialog is submitted:

1. Save the assembly of each team whose players changed (`createAssembly`), as today.
2. If any of those saves fails: do **not** call `updateGame`; restore the dialog's players to the game's saved players; show a message that names the team (home/away) and the reason:
   - `extensions.code === "ENCOUNTER_NOT_STARTED"` → the encounter has not started yet;
   - `extensions.code === "RESULT_EDIT_WINDOW_CLOSED"` → the correction period has passed;
   - otherwise → no permission / could not be saved.
3. Only if all assembly saves succeeded: call `updateGame`.
4. When only scores or the winner changed: no `createAssembly` call (unchanged).

If one team's assembly was saved and the other's was refused, the game is not saved; the saved assembly stays as is and the message names the refused team.
