import { lineUpPlayers } from "@badman/backend-assembly";
import { Assembly, AssemblyData, Player, TeamPlayerMembership } from "@badman/backend-database";
import { TeamPlayerAddedVia } from "@badman/utils";
import { Op, Transaction } from "sequelize";

/** Everyone on a line-up, each once. */
function playersOf(lineUp: AssemblyData | null | undefined): Set<string> {
  return new Set(lineUpPlayers<string>(lineUp));
}

/**
 * Keeps a team's player list in step with one of its line-ups (BAD-497, S1-V6). A team row is
 * one season, so this is the list for that season.
 *
 * - Everyone on the saved line-up who is not on the list joins it, as `LINEUP`.
 * - Before the start, a player taken off the line-up leaves the list again, but only when they
 *   joined through a line-up and are on no other line-up of the team. A player the club added
 *   by hand stays until the club removes them.
 * - From the start nobody leaves: the line-up then records who played.
 *
 * `before` is the line-up as stored before this save (undefined for a first save), `after` the
 * line-up as saved.
 */
export async function syncTeamPlayersFromLineUp({
  teamId,
  encounterId,
  before,
  after,
  started,
  transaction,
}: {
  teamId: string;
  encounterId: string;
  before: AssemblyData | null | undefined;
  after: AssemblyData | null | undefined;
  started: boolean;
  transaction?: Transaction;
}): Promise<void> {
  const onLineUp = playersOf(after);
  const members = await TeamPlayerMembership.findAll({
    attributes: ["playerId", "addedVia"],
    where: { teamId },
    transaction,
  });
  const memberIds = new Set(members.map((member) => member.playerId));

  const missing = [...onLineUp].filter((playerId) => !memberIds.has(playerId));
  if (missing.length > 0) {
    // A line-up may hold an id that is no (longer an active) player; the list keeps players only.
    const players = await Player.findAll({
      attributes: ["id"],
      where: { id: missing },
      transaction,
    });
    const existing = new Set(players.map((player) => player.id));
    const start = new Date();
    const rows = missing
      .filter((playerId) => existing.has(playerId))
      .map((playerId) => ({ teamId, playerId, start, addedVia: TeamPlayerAddedVia.LINEUP }));
    if (rows.length > 0) {
      await TeamPlayerMembership.bulkCreate(rows, { transaction });
    }
  }

  if (started) return;

  const viaLineUp = new Set(
    members
      .filter((member) => member.addedVia === TeamPlayerAddedVia.LINEUP)
      .map((member) => member.playerId)
  );
  const takenOff = [...playersOf(before)].filter(
    (playerId) => !onLineUp.has(playerId) && viaLineUp.has(playerId)
  );
  if (takenOff.length === 0) return;

  const otherLineUps = await Assembly.findAll({
    attributes: ["assembly"],
    where: { teamId, encounterId: { [Op.ne]: encounterId } },
    transaction,
  });
  const onOtherLineUp = new Set(otherLineUps.flatMap((other) => [...playersOf(other.assembly)]));
  const leaving = takenOff.filter((playerId) => !onOtherLineUp.has(playerId));
  if (leaving.length === 0) return;

  await TeamPlayerMembership.destroy({
    where: { teamId, playerId: { [Op.in]: leaving }, addedVia: TeamPlayerAddedVia.LINEUP },
    transaction,
  });
}
