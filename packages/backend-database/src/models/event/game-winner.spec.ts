import { WINNER_STATUS, winningTeam } from "./game.model";

/**
 * Which team a match counts for (BAD-70). The encounter score and the
 * standings must count a forfeit, an absent player or a disqualification for
 * the other team, and a match without a winner for nobody.
 */
describe("winningTeam", () => {
  it.each([
    ["HOME_TEAM_WIN", WINNER_STATUS.HOME_TEAM_WIN],
    ["AWAY_TEAM_FORFEIT", WINNER_STATUS.AWAY_TEAM_FORFEIT],
    ["AWAY_TEAM_PLAYER_ABSENT", WINNER_STATUS.AWAY_TEAM_PLAYER_ABSENT],
    ["AWAY_TEAM_DISQUALIFIED", WINNER_STATUS.AWAY_TEAM_DISQUALIFIED],
  ])("counts %s for the home team", (_name, winner) => {
    expect(winningTeam(winner)).toBe("home");
  });

  it.each([
    ["AWAY_TEAM_WIN", WINNER_STATUS.AWAY_TEAM_WIN],
    ["HOME_TEAM_FORFEIT", WINNER_STATUS.HOME_TEAM_FORFEIT],
    ["HOME_TEAM_PLAYER_ABSENT", WINNER_STATUS.HOME_TEAM_PLAYER_ABSENT],
    ["HOME_TEAM_DISQUALIFIED", WINNER_STATUS.HOME_TEAM_DISQUALIFIED],
  ])("counts %s for the away team", (_name, winner) => {
    expect(winningTeam(winner)).toBe("away");
  });

  it.each([
    ["NOT_YET_PLAYED", WINNER_STATUS.NOT_YET_PLAYED],
    ["NO_PLAYERS_PRESENT", WINNER_STATUS.NO_PLAYERS_PRESENT],
    ["GAME_STOPPED", WINNER_STATUS.GAME_STOPPED],
    ["no winner", null],
    ["no winner", undefined],
  ])("counts %s for nobody", (_name, winner) => {
    expect(winningTeam(winner)).toBeUndefined();
  });
});
