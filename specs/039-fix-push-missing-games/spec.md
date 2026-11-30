# Feature Specification: Complete Result Pushes to Toernooi.nl

**Feature Branch**: `hotfix/039-fix-push-missing-games`  
**Created**: 2026-11-30  
**Status**: Draft  
**Input**: User description: "Fix result pushes to Toernooi.nl dropping games (real fix, not the permission mitigation). Reference: .specify/bugs/encounter-push-missing-games/assessment.md"

## Background

Since the release of 16 November 2026, about 1 in 10 finished competition encounters arrives on Toernooi.nl with one or more played games missing (32 encounters and 54 games up to 30 November; before the release this was about 1 in 200). The cause, confirmed on production data, is documented in the bug assessment: [`.specify/bugs/encounter-push-missing-games/assessment.md`](../../.specify/bugs/encounter-push-missing-games/assessment.md).

In short: when Badman pushes an encounter result, it only enters a game whose players are identical to the line-up the team saved beforehand. A game that was played with a different line-up is left out without any warning, and the push is still recorded as successful. Since the release the saved line-up is much more often out of date, so many more games are left out. Because Badman never overwrites a result that is already on Toernooi.nl, such an incomplete result can no longer be corrected by Badman either.

This feature fixes all three links in that chain: the push itself (stories 1 to 4), the game leader's ability to keep the line-up correct (story 5), and the encounter form saving a game after the line-up was refused (story 6).

Missing games distort ranking points, lead to questions and complaints from players, and leave the federation with manual correction work.

## Clarifications

### Session 2026-11-30

- Q: During which period may the game leader save the line-ups of the encounter they lead? → A: From the encounter's planned start until 36 hours after it, limited to their own encounter. The start is the same moment from which the encounter form can be opened in the app; outside the period only encounter administrators (and the people who can today) may save.
- Q: What does the encounter form do when saving a line-up is refused while the players of a game were changed? → A: Block: the game is not saved at all in that attempt; the form shows the previous players and a message naming the team and the reason.
- Q: Which encounters does the one-off repair cover? → A: Every encounter of the current season that was pushed with played games missing, determined when the repair runs (41 on 30 November, of which 32 since the release).
- Q: Who is informed when a push cannot enter all played games? → A: The dev team only, in the same way as other failed pushes today; the message names the encounter, the game and the cause.
- Q: Does the federation need to approve Badman completing partial results on Toernooi.nl? → A: Yes, before the one-off repair run; the completing behaviour itself ships with the fix.
- Q: May a missing game be completed on a neighbouring row when its own row already holds another of Badman's games? → A: No; comparison is strictly row by row, and such encounters (9 known) are skipped and reported for manual completion.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Every played game reaches Toernooi.nl (Priority: P1)

A game leader enters all games of an encounter in Badman and marks the encounter as finished. The complete result, every played game with its players and scores, appears on Toernooi.nl, also when the players who actually played differ from the line-up that was saved before the encounter.

**Why this priority**: This is the defect itself. Until it is solved, new incomplete results keep appearing every competition day.

**Independent Test**: Enter an encounter in which at least one game is played by other players than the saved line-up, finish it, and check that all games are present on Toernooi.nl.

**Acceptance Scenarios**:

1. **Given** an encounter where all games match the saved line-ups, **When** the result is pushed, **Then** all played games appear on Toernooi.nl on the correct rows, as before.
2. **Given** an encounter where one doubles game was played by a different pair than the saved line-up, **When** the result is pushed, **Then** that game appears on Toernooi.nl on the row of its own game number with the players who actually played.
3. **Given** an encounter where the doubles pairs are saved under a different game number than the one they played, **When** the result is pushed, **Then** each game appears on the row of the game number it has in Badman.
4. **Given** an encounter with a substitute in a singles game, **When** the result is pushed, **Then** the game appears with the substitute as player.

---

### User Story 2 - An incomplete result is never saved as a success (Priority: P1)

When Badman cannot place a played game on the Toernooi.nl form, nothing is saved on Toernooi.nl, the push is recorded as failed with a reason that names the game, and the people who monitor pushes are informed the same way as for other failed pushes.

**Why this priority**: The damage of the current defect comes from it being silent. A push that fails visibly can be retried or handled; a push that claims success with missing games goes unnoticed until players complain.

**Independent Test**: Push an encounter with a played game that cannot be placed (for example a game without a usable game number) and check that Toernooi.nl is unchanged, the push is marked failed, and the failure names the game.

**Acceptance Scenarios**:

1. **Given** an encounter where one played game cannot be placed on a row, **When** the result is pushed, **Then** no result is saved on Toernooi.nl and the push is recorded as failed.
2. **Given** such a failed push, **When** an operator looks at the failure, **Then** the reason states which game could not be placed and why.
3. **Given** such a failed push, **When** the encounter data is corrected in Badman, **Then** a later push can succeed and enter the complete result.
4. **Given** a successful push, **When** an operator looks at the push record, **Then** it lists exactly the games that were entered on Toernooi.nl.

---

### User Story 3 - Badman completes its own incomplete result (Priority: P2)

For an encounter where Toernooi.nl already holds part of the result and everything that is there is identical to what Badman has, Badman adds the missing games and leaves the existing ones untouched. If anything on Toernooi.nl differs from Badman, Badman changes nothing, exactly as today.

**Why this priority**: Without this, the encounters that are already incomplete can only be repaired by hand. It comes after stories 1 and 2 because it repairs past damage rather than preventing new damage.

**Independent Test**: Take an encounter that has 6 of 8 games on Toernooi.nl, all identical to Badman, push it, and check that the 2 missing games are added and the 6 existing games are unchanged.

**Acceptance Scenarios**:

1. **Given** Toernooi.nl holds some games of an encounter and each of them has the same players and set scores as in Badman, **When** the result is pushed, **Then** only the empty games are filled in and the existing games are not modified.
2. **Given** Toernooi.nl holds a game whose players or scores differ from Badman, **When** the result is pushed, **Then** nothing is changed on Toernooi.nl and the push is recorded as skipped because a result is already present.
3. **Given** Toernooi.nl holds a result that was entered as a team result only (for example a forfeit) without individual games, **When** the result is pushed, **Then** nothing is changed on Toernooi.nl and the push is recorded as skipped.
4. **Given** Toernooi.nl already holds the complete result identical to Badman, **When** the result is pushed, **Then** nothing is changed and the encounter is recorded as in sync.

---

### User Story 4 - The already affected encounters are repaired (Priority: P2)

The federation's competition manager gets every encounter of the current season that was pushed with played games missing (41 on 30 November, of which 32 since the release) completed on Toernooi.nl without entering the missing games by hand.

**Why this priority**: This is what the federation asked for. It depends on story 3.

**Independent Test**: After the one-off repair run, open the affected encounters on Toernooi.nl, starting with the 32 listed in the bug assessment, and check that every game that has a result in Badman is present.

**Acceptance Scenarios**:

1. **Given** all encounters of the current season that were pushed with played games missing at the moment the repair starts, **When** the one-off repair is run, **Then** each encounter is pushed once more under the rules of story 3.
2. **Given** the repair has run, **When** the outcome is reviewed, **Then** for every encounter it is recorded whether it was completed, was already complete, or was skipped because Toernooi.nl differs from Badman.
3. **Given** an encounter was skipped during the repair, **When** the outcome is reported, **Then** the federation receives the list of skipped encounters so they can be handled by hand.

---

### User Story 5 - The game leader can keep the line-up correct during the encounter (Priority: P2)

While entering results, the game leader changes the players of a game because the line-up on the day differs from what was registered. The registered line-up of the team concerned, home or away, is updated along with the game, without an error, as it was before the release of 16 November.

The same period is applied to the game leader's existing right to set a temporary captain, which today has no time limit at all.

**Why this priority**: Since the release the game leader is refused when saving a team's line-up unless they happen to be that team's captain or a club administrator. This is what made line-ups go stale and exposed the push defect. With stories 1 and 2 it no longer causes missing games, but the registered line-up stays wrong (it is used elsewhere, for example line-up validation and exports) and the game leader gets an error on a normal action.

**Independent Test**: As a game leader who is not captain of the away team, change the away players of a game during the encounter and check that both the game and the away team's registered line-up show the new players and no error is shown.

**Acceptance Scenarios**:

1. **Given** a user who is the game leader of an encounter and has no other role for either team, **When** they save a changed line-up for the home or the away team of that encounter from the encounter's planned start until 36 hours after it, **Then** the line-up is saved.
2. **Given** the same user, **When** they try to save a line-up for a team in an encounter where they are not the game leader, **Then** the save is refused as it is today.
3. **Given** the game leader of an encounter, **When** more than 36 hours have passed since the planned start, **Then** saving a line-up for that encounter is refused with the same message as correcting a result, and only an encounter administrator can still save it.
4. **Given** the game leader of an encounter, **When** the planned start has not been reached yet, **Then** saving a line-up for either team is refused with a message that the encounter has not started, however long ago they were appointed.
5. **Given** a team captain, temporary captain or club administrator, **When** they save their team's line-up, **Then** nothing changes compared to today.
6. **Given** the game leader of an encounter, **When** they set a temporary captain for either team, **Then** the same period applies: allowed from the encounter's planned start until 36 hours after it, refused before and after.

---

### User Story 6 - The encounter form never leaves a game and the line-up out of step (Priority: P3)

When a game leader saves a game with changed players and the line-up cannot be saved, the form does not save the game with the new players either. The game leader sees a clear message saying that the change was not saved and why, and the form still shows the previous players.

**Why this priority**: This is the second half of how the data went inconsistent: the form reported an error on the line-up but saved the game anyway. After story 5 a refused line-up save is rare, so this is a safety net. It is delivered in the frontend application, separately from the other stories.

**Independent Test**: Force the line-up save to be refused (for example as a user without any role on the encounter), change the players of a game and save; check that the game still has its previous players and a clear message is shown.

**Acceptance Scenarios**:

1. **Given** a change of players in a game, **When** saving the line-up is refused or fails, **Then** the game is not saved with the new players and the form shows the players as they were.
2. **Given** that situation, **When** the message is shown, **Then** it states that the change of players was not saved and, when known, the reason (no permission, the encounter has not started, or the correction period has passed).
3. **Given** a change of scores only, without a change of players, **When** the game is saved, **Then** no line-up save is attempted and the game is saved as today.
4. **Given** a change of players for both teams where one line-up save succeeds and the other is refused, **When** the game is saved, **Then** the game is not saved with the new players and the message names the team whose line-up was refused.

---

### Edge Cases

- A game that was not played (no winner and no score) is not entered and does not make the push fail.
- A game ended by walkover, injury or disqualification counts as played and is entered with its outcome.
- A player who is not known in the Toernooi.nl player list is handled as today (added as an unknown player); if that fails, the push fails without saving.
- A player in Badman without a federation member number: the game cannot be entered, so the whole push fails without saving and names that game and player.
- Two games in Badman claim the same game number, or a game has no game number: the push fails without saving.
- A push failed because of the encounter's data and nobody has changed anything since: it is not retried and not reported again; once the data is corrected it is retried automatically.
- An encounter of a team type without a row mapping (national): the push fails without saving and names the cause.
- The saved line-up of one or both teams is missing entirely: the push no longer depends on it and proceeds.
- Toernooi.nl rejects the save (for example a player has played too many games): handled as today, the push fails and nothing is recorded as pushed.
- The season of the encounter is closed: no push, as today.
- During a repair, a game on Toernooi.nl has the same players as Badman but in a different order within the pair: treated as identical.
- The game leader opens the form on the day but before the planned start (for example the teams begin early): line-up and temporary-captain changes by the game leader are refused until the planned start; a captain or club administrator can make them.
- The game leader of an encounter is replaced during the encounter: only the current game leader may save line-ups on that ground; the previous one is refused.
- A game leader saves a line-up that would be invalid under the line-up rules (for example a player in too many games): handled as today; this feature only changes who may save, not what may be saved.
- A line-up save succeeds but the game save then fails: the form reports that the game was not saved; the line-up keeps the new players and saving the game again brings both in step.
- A game that Badman pushed earlier sits on a different row on Toernooi.nl than the row of its game number (known for 9 encounters): this counts as a difference, so nothing is changed and the encounter is reported as skipped for manual completion.
- During a repair, a game on Toernooi.nl has players but no score: treated as different from Badman unless Badman also has no score for it; when different, nothing is changed.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST enter every played game of a finished encounter on Toernooi.nl when it pushes the result.
- **FR-002**: The system MUST determine the Toernooi.nl row of a game from the game's own number in Badman, and MUST NOT require the game's players to match the line-up saved for the team.
- **FR-003**: The system MUST enter each game with the players recorded on that game in Badman.
- **FR-004**: The system MUST NOT save a result on Toernooi.nl when one or more played games could not be entered completely.
- **FR-005**: When a push is abandoned under FR-004, the system MUST record it as failed with a machine-readable reason and a description that identifies the game concerned and the cause.
- **FR-005a**: A push that fails under FR-004 MUST be reported to the dev team only, through the existing failed-push notification, naming the encounter, the game and the cause. It MUST be reported once per failure and MUST NOT be reported again while the encounter's data is unchanged. Game leaders, clubs and the federation are not notified automatically.
- **FR-006**: A push abandoned under FR-004 MUST NOT mark the encounter as synchronised. Because the cause lies in the encounter's data, it MUST NOT be retried blindly; it MUST be retried automatically once the encounter, one of its games or one of the players in those games has been changed since the failure, and whenever a user saves the encounter again.
- **FR-007**: The record of a successful push MUST list exactly the games that were entered on Toernooi.nl in that push.
- **FR-008**: When Toernooi.nl already holds games for the encounter, the system MUST compare each of them, row by row, with the game that has that row's game number in Badman, on players and set scores, before changing anything. A game found on another row than its own counts as a difference.
- **FR-009**: When every game already on Toernooi.nl is identical to Badman, the system MUST enter only the games that are empty on Toernooi.nl, each on the row of its own game number, and MUST NOT clear or modify the games already present.
- **FR-010**: When any game already on Toernooi.nl differs from Badman, or a team result was entered without individual games, the system MUST NOT change anything on Toernooi.nl and MUST record the push as skipped because a result is present, as it does today.
- **FR-011**: When the result on Toernooi.nl is already complete and identical to Badman, the system MUST record the encounter as synchronised without changing Toernooi.nl.
- **FR-012**: The record of a push that completed an existing result MUST state which games were already present and which were added.
- **FR-013**: The system MUST provide a one-off way to push again every encounter of the current season that was pushed with played games missing. The set MUST be determined when the repair runs, MUST be reviewable as an explicit list before anything is pushed, and the repair MUST NOT touch encounters outside that list. It MUST report per encounter whether it was completed, already complete, skipped or failed. An encounter that the repair skips or fails MUST be left marked as synchronised as it was before the repair, so it is not picked up again automatically.
- **FR-013a**: The one-off repair MUST NOT be run until the federation's competition manager has explicitly approved it, having seen the list of encounters; the approval is recorded with the repair outcome. The completing behaviour of FR-008 to FR-012 is not gated by this approval.
- **FR-014**: The rules for closed seasons and for results entered by a club or the sports commission MUST remain unchanged: Badman never overwrites such a result.
- **FR-015**: The documented result-entry rules MUST be updated to describe when Badman completes an existing result and when it leaves it alone.
- **FR-016**: The game leader of an encounter MUST be able to save the line-up of both the home and the away team of that encounter, in addition to the people who can do so today.
- **FR-017**: The game leader's right under FR-016 MUST be limited to the encounter they lead and to the period from the encounter's planned start until 36 hours after it. The start of that period MUST be the same moment from which the encounter form can be opened in the app. Before the planned start and after the 36 hours the game leader's save MUST be refused; outside the period only the people who can save a line-up today may do so.
- **FR-018**: A refused line-up save MUST return a classified reason that lets the form tell apart "no permission", "encounter has not started" and "correction period has passed".
- **FR-018a**: The game leader's existing right to set a temporary captain for either team MUST be limited to the same period as FR-017, with the same classified reasons when refused. The rights of captains and club administrators to set a temporary captain are unchanged.
- **FR-019**: The encounter form MUST NOT save a game with changed players when saving the line-up of a team concerned was refused or failed; nothing of that game (players, scores or winner) is saved in that attempt.
- **FR-020**: When FR-019 applies, the encounter form MUST show the game's previous players and a message stating that the change was not saved, for which team, and the reason when known.
- **FR-021**: The encounter form MUST NOT attempt a line-up save when only scores or the winner of a game change.
- **FR-022**: The permission documentation MUST be updated to list the game leader's right to save line-ups and to set temporary captains, and the period that applies to both.

### Key Entities

- **Encounter**: A team match between a home and an away team in a competition, consisting of a fixed set of games; has a finished state and a record of when its result was last pushed.
- **Game**: One singles or doubles match within an encounter; has a game number and type, the players who played it, set scores and a winner.
- **Saved line-up (assembly)**: The line-up a team registered for the encounter, per game position. After this feature it is no longer used to decide which games are pushed, and the encounter's game leader may again keep it up to date during the encounter.
- **Game leader**: The person responsible for entering the result of one encounter; their rights under this feature apply to that encounter only.
- **Toernooi.nl result**: The result as it stands on the federation's site for the encounter: per game the players, scores and winner, or a team result without games.
- **Push record**: The audit entry of a push attempt: pushed, completed, skipped or failed, with the games concerned and the reason.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: From the day the fix is live, no encounter is recorded as successfully pushed while a played game is missing on Toernooi.nl (measured weekly with the comparison used in the bug assessment; target 0, against 15 to 17 per week now).
- **SC-002**: All affected encounters of the current season (41 on 30 November) are either complete on Toernooi.nl or individually reported as skipped with a reason within one working day after the federation approved the repair run.
- **SC-003**: Every affected encounter in which the games already on Toernooi.nl are on their own rows and identical to Badman is completed in full by Badman without manual entry. The encounters that are skipped (at least 9 are known in advance) are reported individually to the federation.
- **SC-004**: No game that was already on Toernooi.nl before a push is modified by that push (0 cases, verifiable from the push records).
- **SC-005**: Every push that could not enter all played games is visible as a failed push naming the game, within the same time frame in which other failed pushes are reported today.
- **SC-006**: The share of finished encounters that reach Toernooi.nl complete on the first push does not drop below the pre-release level (99% or higher).
- **SC-007**: The number of encounters per week in which a team's line-up is updated during the encounter returns to the pre-release range (28 to 46 per week, against 14 now).
- **SC-008**: For encounters finished after both parts are live, fewer than 1% have a played game whose players differ from the registered line-up for that game (against about 10% now), measured weekly with the comparison used in the bug assessment.
- **SC-009**: A game leader who changes players during the period in which they may do so (planned start until 36 hours after) is never refused for lack of permission; every refusal of a game leader's line-up or temporary-captain change is logged with its reason so this can be checked.

## Assumptions

- The game number of a game in Badman corresponds one-to-one to a fixed row on the Toernooi.nl form for men's, women's and mixed teams; verified on this season's production data during planning (research R1). The national team type has no row mapping and no encounters this season: a push for such an encounter fails without saving and names the cause.
- "Played" means the game has a winner or at least one set score in Badman.
- "Identical" for the comparison in story 3 means the same set of players per side and the same set scores; the order of the two players within a pair is not significant. For a game without set scores (for example a walkover) the recorded outcome is compared instead.
- Completing a partial result that Badman itself pushed does not change anything already present on Toernooi.nl, so it ships with the fix without separate approval. The one-off repair run does require the competition manager's explicit approval first (see Clarifications).
- The game leader's rights on line-ups and temporary captains run from the encounter's planned start until 36 hours after it. The 36-hour end is taken from the federation's rule for result corrections; the federation confirmed that rule for results only, so its use for line-ups and temporary captains is confirmed with the competition manager together with the repair approval. Encounter administrators are not limited by the period; captains, temporary captains and club administrators keep the rights they have today.
- A game leader is appointed by the home club, possibly days in advance. Without a start to the period the home side could change the away team's line-up or temporary captain before the encounter; the start bound exists to prevent that.
- Restoring the game leader's right is intended: the restriction introduced on 16 November was aimed at users with no role on the encounter, not at the game leader.
- Story 6 is delivered in the frontend application, which lives in a separate repository and has its own release; stories 1 to 5 do not depend on it and can go live first.
- The line-up and the game are saved as two separate actions; making them a single all-or-nothing action is not required, as long as the form does not save the game after a refused line-up save.
- The two reported encounters that were never finished in Badman (matches 239 and 1321 of one event) are out of scope: Badman did not push them.
- The fix is released as a production hotfix; no change to how or when a push is triggered is needed.
- More pushes will be reported as failed right after release than before, because cases that were silently incomplete now fail visibly. This is intended.
