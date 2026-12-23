/**
 * How a player joined a team's player list (BAD-497). A player put on a line-up joins the list
 * by `LINEUP` and leaves it again when taken off that line-up before the encounter, unless they
 * are on another line-up of the team. A player the club added stays until the club removes them.
 */
export enum TeamPlayerAddedVia {
  MANUAL = "MANUAL",
  LINEUP = "LINEUP",
}
