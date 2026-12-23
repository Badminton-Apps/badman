import { lineUpPlayers } from "@badman/backend-assembly";
import {
  Assembly,
  AssemblyData,
  AuditService,
  Player,
  Team,
  TeamPlayerMembership,
} from "@badman/backend-database";
import { LoggingAction, TeamPlayerAddedVia } from "@badman/utils";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";

/** Everyone on a line-up, each once. */
function playersOf(lineUp: AssemblyData | null | undefined): Set<string> {
  return new Set(lineUpPlayers<string>(lineUp));
}

/**
 * Keeps a team's player list in step with one of its line-ups (BAD-497, S1-V6). A team row is
 * one season, so this is the list for that season. Rule: docs/team-player-list-rules.md.
 *
 * - Everyone on the saved line-up who is not on the list joins it, as `LINEUP`. A row of theirs
 *   that was ended (`end`) is opened again.
 * - Before the start, a player taken off the line-up leaves the list again, but only when they
 *   joined through a line-up and are on no other line-up of the team (also not on the line-up
 *   kept from the start of an encounter, BAD-494). A player the club added stays until the club
 *   removes them. Each removal gets an audit entry, like a removal by the club.
 * - From the start nobody leaves: the line-up then records who played.
 *
 * Runs in its own transaction that first locks the team row, so two line-up saves of one team
 * update its list one after the other. `before` is the line-up as stored before this save
 * (undefined for a first save), `after` the line-up as saved, `actorId` who saved it.
 */
export async function syncTeamPlayersFromLineUp(
  sequelize: Sequelize,
  {
    teamId,
    encounterId,
    before,
    after,
    started,
    actorId,
  }: {
    teamId: string;
    encounterId: string;
    before: AssemblyData | null | undefined;
    after: AssemblyData | null | undefined;
    started: boolean;
    actorId?: string;
  }
): Promise<void> {
  const transaction = await sequelize.transaction();
  try {
    const team = await Team.findByPk(teamId, {
      attributes: ["id"],
      lock: transaction.LOCK.UPDATE,
      transaction,
    });
    if (team) {
      await sync();
    }
    await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }

  async function sync() {
    const onLineUp = playersOf(after);
    const members = await TeamPlayerMembership.findAll({
      attributes: ["playerId", "addedVia", "end"],
      where: { teamId },
      transaction,
    });
    const memberIds = new Set(members.map((member) => member.playerId));

    const ended = members
      .filter((member) => member.end && member.playerId && onLineUp.has(member.playerId))
      .map((member) => member.playerId as string);
    if (ended.length > 0) {
      await TeamPlayerMembership.update(
        { end: null as unknown as Date },
        { where: { teamId, playerId: { [Op.in]: ended } }, transaction }
      );
    }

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
      attributes: ["assembly", "startAssembly"],
      where: { teamId, encounterId: { [Op.ne]: encounterId } },
      transaction,
    });
    const onOtherLineUp = new Set(
      otherLineUps.flatMap((other) => [
        ...playersOf(other.assembly),
        ...playersOf(other.startAssembly),
      ])
    );
    const leaving = takenOff.filter((playerId) => !onOtherLineUp.has(playerId));
    if (leaving.length === 0) return;

    await TeamPlayerMembership.destroy({
      where: { teamId, playerId: { [Op.in]: leaving }, addedVia: TeamPlayerAddedVia.LINEUP },
      transaction,
    });
    await AuditService.recordMany(
      leaving.map((playerId) => ({
        action: LoggingAction.RecordDeleted,
        actorId,
        entity: "Team" as const,
        id: teamId,
        before: { playerId },
      })),
      transaction
    );
  }
}
