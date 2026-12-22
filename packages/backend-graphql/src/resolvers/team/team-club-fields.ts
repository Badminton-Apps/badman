import { Location, Team } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";
import { GraphQLError } from "graphql";
import { Op, Transaction } from "sequelize";
import { ErrorCode, hasClubMembership } from "../../utils";

/**
 * The checks that tie a new team to its club (BAD-482), shared by createTeam,
 * createTeams and the enrollment submit. updateTeam applies the same rules to
 * changed values (BAD-469). A refusal is BAD_USER_INPUT naming the field.
 */

type ErrorExtensions = Record<string, unknown>;

function refuse(message: string, field: string, errorExtensions?: ErrorExtensions): never {
  throw new GraphQLError(message, {
    extensions: { ...errorExtensions, code: ErrorCode.BAD_USER_INPUT, field },
  });
}

/**
 * A team continues a `link` (the id that follows a team across seasons) only
 * when the earlier teams with it belong to the same club. A global club admin
 * may continue another club's link from an earlier season, for a club merger.
 * Two clubs never share a link within one season, so a team of another club
 * with the link in this season is refused for everyone.
 */
export async function assertLinkOfClub({
  link,
  clubId,
  season,
  allowOtherClubLink,
  errorExtensions,
  transaction,
}: {
  link?: string | null;
  clubId: string;
  season: number;
  allowOtherClubLink: boolean;
  errorExtensions?: ErrorExtensions;
  transaction?: Transaction;
}): Promise<void> {
  if (!link) return;

  const otherClubTeams = await Team.findAll({
    attributes: ["clubId", "season"],
    where: { link, clubId: { [Op.ne]: clubId } },
    transaction,
  });
  if (otherClubTeams.length === 0) return;

  const sameSeason = otherClubTeams.some((team) => team.season === season);
  if (sameSeason || !allowOtherClubLink) {
    refuse("The link belongs to a team of another club", "link", errorExtensions);
  }
}

/**
 * The captain needs a confirmed membership of the club that has not ended (it
 * may start later, for next season's teams), and a preferred location must be
 * one of the club's. Empty values are not checked.
 */
export async function assertCaptainAndLocationsOfClub({
  clubId,
  captain,
  locations = [],
  errorExtensions,
  transaction,
}: {
  clubId: string;
  captain?: { field: string; id?: string | null };
  locations?: { field: string; id?: string | null }[];
  errorExtensions?: ErrorExtensions;
  transaction?: Transaction;
}): Promise<void> {
  if (captain?.id) {
    const member = IsUUID(captain.id) && (await hasClubMembership(captain.id, clubId, transaction));
    if (!member) {
      refuse("The captain must be a member of the team's club", captain.field, errorExtensions);
    }
  }

  for (const location of locations) {
    if (location.id && !(await isClubLocation(location.id, clubId, transaction))) {
      refuse("The location must belong to the team's club", location.field, errorExtensions);
    }
  }
}

/** Whether the location exists and belongs to the club. */
export async function isClubLocation(
  locationId: string,
  clubId: string | undefined,
  transaction?: Transaction
): Promise<boolean> {
  if (!clubId || !IsUUID(locationId)) return false;
  const location = await Location.findByPk(locationId, {
    attributes: ["id", "clubId"],
    transaction,
  });
  return location?.clubId === clubId;
}
