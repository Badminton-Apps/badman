import { Location, Team } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";
import { GraphQLError } from "graphql";
import { Op, Transaction } from "sequelize";
import { ErrorCode, hasClubMembership } from "../../utils";

/**
 * The checks that tie a team to its club: on create (createTeam, createTeams,
 * the enrollment submit; BAD-482) for the values sent, and on update
 * (updateTeam, setTeamCaptain, addLocationFromTeam; BAD-469) for the values
 * that change. A refusal is BAD_USER_INPUT naming the field.
 */

type ErrorExtensions = Record<string, unknown>;

export function badUserInput(
  message: string,
  field: string,
  errorExtensions?: ErrorExtensions
): GraphQLError {
  return new GraphQLError(message, {
    extensions: { ...errorExtensions, code: ErrorCode.BAD_USER_INPUT, field },
  });
}

/**
 * Whether a new team may continue `link` (the id that follows a team across
 * seasons). Call it when the club has no team with the link in this season
 * yet; the club's own team for the season is matched before, so a team
 * Badminton Vlaanderen moved to the club is found as its own.
 *
 * - Another club's team with the link in this season: refused for everyone,
 *   two clubs never share a link within a season.
 * - Otherwise the most recent earlier team with the link decides: it must be
 *   the club's, so a move counts from the season it happened. A global club
 *   admin may continue another club's link, for a club merger.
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

  const teams = await Team.findAll({
    attributes: ["clubId", "season"],
    where: { link, season: { [Op.lte]: season } },
    order: [["season", "DESC"]],
    transaction,
  });

  const otherClubThisSeason = teams.some(
    (team) => team.season === season && team.clubId !== clubId
  );
  const previous = teams.find((team) => team.season !== undefined && team.season < season);
  const continuesOtherClub = !!previous && previous.clubId !== clubId;

  if (otherClubThisSeason || (continuesOtherClub && !allowOtherClubLink)) {
    throw badUserInput("The link belongs to a team of another club", "link", errorExtensions);
  }
}

/**
 * The captain needs a confirmed membership of the club that runs into the
 * team's season (`hasClubMembership`), and a preferred location must be one of
 * the club's. Empty values are not checked.
 */
export async function assertCaptainAndLocationsOfClub({
  clubId,
  season,
  captain,
  locations = [],
  errorExtensions,
  transaction,
}: {
  clubId: string | undefined;
  season: number | undefined;
  captain?: { field: string; id?: string | null };
  locations?: { field: string; id?: string | null }[];
  errorExtensions?: ErrorExtensions;
  transaction?: Transaction;
}): Promise<void> {
  if (captain?.id) {
    const member =
      !!clubId &&
      IsUUID(captain.id) &&
      (await hasClubMembership(captain.id, clubId, { season, transaction }));
    if (!member) {
      throw badUserInput(
        "The captain must be a member of the team's club",
        captain.field,
        errorExtensions
      );
    }
  }

  for (const location of locations) {
    if (location.id && !(await isClubLocation(location.id, clubId, transaction))) {
      throw badUserInput(
        "The location must belong to the team's club",
        location.field,
        errorExtensions
      );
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
