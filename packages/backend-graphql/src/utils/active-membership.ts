import { ClubPlayerMembership } from "@badman/backend-database";
import { membershipCheckInstant } from "@badman/utils";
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
 * Whether the player has a confirmed membership of the club that runs into the
 * team's season: it may start later (a transfer on 1 July counts), and it must
 * not end before the later of today and the season's membership check moment
 * (`membershipCheckInstant`, midday on 1 July). So in May a membership that
 * ends on 30 June does not count for next season's team, the same moment the
 * enrollment's player-club rule uses (BAD-482).
 */
export async function hasClubMembership(
  playerId: string,
  clubId: string,
  { season, transaction }: { season: number | undefined; transaction?: Transaction }
) {
  const now = new Date();
  // Every team has a season; without one only today counts.
  const seasonStart = season === undefined ? now : membershipCheckInstant(season);
  const runsPast = seasonStart > now ? seasonStart : now;
  const membership = await ClubPlayerMembership.findOne({
    attributes: ["id"],
    where: {
      playerId,
      clubId,
      confirmed: true,
      [Op.or]: [{ end: null }, { end: { [Op.gt]: runsPast } }],
    },
    transaction,
  });
  return !!membership;
}
