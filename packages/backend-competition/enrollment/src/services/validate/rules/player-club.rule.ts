import { Club, ClubPlayerMembership, Player } from "@badman/backend-database";
import { ClubMembershipType, membershipCheckInstant } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationError, RuleResult } from "../../../models";
import { Rule, SubmitBehaviour } from "./_rule.base";

/**
 * Checks that every player may play for the club in the season (C320 art. 44,
 * C925, C950). See `clubsThePlayerMayPlayFor` for which memberships count.
 */
export class PlayerClubRule extends Rule {
  /**
   * Badminton Vlaanderen blocks this once memberships come from Twizzit.
   * Badman does not sync them yet, so it warns (BAD-398, S1-V4 e).
   */
  readonly onSubmit: SubmitBehaviour = "warn";

  async validate(enrollment: EnrollmentValidationData): Promise<RuleResult[]> {
    const results = [] as RuleResult[];
    // get all players from the teams
    const playerIds = new Set<string>();

    for (const { basePlayers, teamPlayers, backupPlayers } of enrollment.teams) {
      const baseIds = basePlayers?.map((p) => p.id ?? "") ?? [];
      const teamIds = teamPlayers?.map((p) => p.id ?? "") ?? [];
      const backupIds = backupPlayers?.map((p) => p.id ?? "") ?? [];

      baseIds.forEach((id) => playerIds.add(id));
      teamIds.forEach((id) => playerIds.add(id));
      backupIds.forEach((id) => playerIds.add(id));
    }

    const final = Array.from(playerIds);

    // get all players from the ids
    const players = await Player.findAll({
      where: {
        id: final?.filter((id) => !!id) ?? [],
      },
    });

    if (enrollment.club?.id == null) {
      this.logger.error(`No Club not found`);
      return [];
    }

    for (const { teamPlayers, team, backupPlayers, basePlayers } of enrollment.teams) {
      if (!team?.id) {
        continue;
      }

      const errors = [] as EnrollmentValidationError[];
      const warnings = [] as EnrollmentValidationError[];

      // All base players should be from the teams's club
      const basePlayerErrors = await this.checkPlayersClub(
        players,
        basePlayers?.map((p) => p.id ?? "") ?? [],
        enrollment.club,
        enrollment.season
      );

      if (basePlayerErrors.length > 0) {
        errors.push(...(basePlayerErrors.filter((e) => !!e) as EnrollmentValidationError[]));
      }

      // Team players and backup players should be from the club as well
      const teamPlayerErrors = await this.checkPlayersClub(
        players,
        teamPlayers?.map((p) => p.id ?? "") ?? [],
        enrollment.club,
        enrollment.season
      );
      const backupPlayerErrors = await this.checkPlayersClub(
        players,
        backupPlayers?.map((p) => p.id ?? "") ?? [],
        enrollment.club,
        enrollment.season
      );

      if (teamPlayerErrors.length > 0) {
        errors.push(...(teamPlayerErrors.filter((e) => !!e) as EnrollmentValidationError[]));
      }

      if (backupPlayerErrors.length > 0) {
        errors.push(...(backupPlayerErrors.filter((e) => !!e) as EnrollmentValidationError[]));
      }

      results.push({
        teamId: team.id,
        errors,
        warnings,
        valid: errors.length === 0,
      });
    }

    return results;
  }

  private async checkPlayersClub(
    playerList: Player[],
    playersToCheck: string[],
    club: Club,
    season: number
  ) {
    const checkMoment = membershipCheckInstant(season);

    const reuslts = playersToCheck.map(async (id) => {
      const player = playerList.find((p) => p.id === id);
      if (!player) {
        this.logger.error(`Player with id ${id} not found`);
        return;
      }

      const clubs = (await player.getClubs()) as (Club & {
        ClubPlayerMembership: ClubPlayerMembership;
      })[];

      const eligibleClubs = clubsThePlayerMayPlayFor(clubs, checkMoment);

      // else if the player has no active club
      if (eligibleClubs.length == 0) {
        return {
          message: "all.v1.entryTeamDrawer.validation.errors.player-club-none",
          params: {
            playerFullName: player.fullName,
            player: { fullName: player.fullName, id: player.id },
          },
        } as EnrollmentValidationError;
      }

      if (eligibleClubs.find((c) => c.ClubPlayerMembership.clubId === club.id)) {
        return;
      }

      const firstClub = eligibleClubs[0];

      // else return the error
      return {
        message: "all.v1.entryTeamDrawer.validation.errors.player-club",
        params: {
          playerFullName: player.fullName,
          clubName: club.name,
          activeClubName: firstClub.name,
          player: { fullName: player.fullName, id: player.id },
          club: { name: club.name, id: club.id },
          activeClub: { name: firstClub.name, id: firstClub.id },
        },
      } as EnrollmentValidationError;
    });

    return await Promise.all(reuslts);
  }
}

/**
 * The clubs a player may play for in a season, checked at `checkMoment`
 * (midday on 1 July, when transfers and loans have taken effect; C925, C950,
 * `membershipCheckInstant`).
 *
 * Only memberships Badminton Vlaanderen confirmed count: the transfers and
 * loans on its own list (BAD-400). A loaned player plays for the borrowing
 * club only (C950 art. 2), so a confirmed loan replaces the other memberships
 * for that season.
 */
function clubsThePlayerMayPlayFor<T extends { ClubPlayerMembership: ClubPlayerMembership }>(
  clubs: T[],
  checkMoment: Date
): T[] {
  const active = clubs.filter((c) => c.ClubPlayerMembership.isActiveFrom(checkMoment));
  const loans = active.filter(
    (c) => c.ClubPlayerMembership.membershipType === ClubMembershipType.LOAN
  );
  return loans.length > 0 ? loans : active;
}
