import { ClubPlayerMembership } from "@badman/backend-database";
import { Op, Transaction } from "sequelize";

/**
 * Confirmed memberships that run on `now`: started, and not ended. Unconfirmed
 * memberships do not count, the same rule as the player's current clubs.
 */
export function activeMembershipWhere(now: Date): {
  confirmed: true;
  start: { [Op.lte]: Date };
  [Op.or]: [{ end: null }, { end: { [Op.gt]: Date } }];
} {
  return {
    confirmed: true,
    start: { [Op.lte]: now },
    [Op.or]: [{ end: null }, { end: { [Op.gt]: now } }],
  };
}

/** Clubs where the player has a confirmed membership that runs today. */
export async function activeClubIdsOf(playerId: string) {
  const memberships = await ClubPlayerMembership.findAll({
    attributes: ["clubId"],
    where: { playerId, ...activeMembershipWhere(new Date()) },
  });
  return [...new Set(memberships.map((m) => m.clubId).filter((id): id is string => !!id))];
}

/**
 * Whether the player has a confirmed membership of the club that has not ended.
 * It may start later: during enrollment a team for next season can have a
 * captain whose membership starts on 1 July.
 */
export async function hasClubMembership(
  playerId: string,
  clubId: string,
  transaction?: Transaction
) {
  const membership = await ClubPlayerMembership.findOne({
    attributes: ["id"],
    where: {
      playerId,
      clubId,
      confirmed: true,
      [Op.or]: [{ end: null }, { end: { [Op.gt]: new Date() } }],
    },
    transaction,
  });
  return !!membership;
}
