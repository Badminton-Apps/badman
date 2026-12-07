import { Club, ClubPlayerMembership, Player } from "@badman/backend-database";
import { ClubMembershipType, membershipWindow } from "@badman/utils";
import { Injectable, Logger } from "@nestjs/common";
import { Op } from "sequelize";
import * as XLSX from "xlsx";

@Injectable()
export class LoansService {
  private readonly logger = new Logger(LoansService.name);

  public async process(file: Buffer, season: number) {
    const mappedData = await this._readFile(file);
    this.logger.debug(`Processing ${mappedData.length} loans`);
    if (mappedData.length === 0) {
      this.logger.error("No data found in file");
      return { message: false };
    }

    return await this._createMemberships(mappedData, season);
  }

  private async _createMemberships(data: Loans[], season: number) {
    const players = await Player.findAll({
      attributes: ["id", "memberId", "firstName", "lastName"],
      where: {
        memberId: data.map((d) => `${d.Lidnummer}`),
      },
    });

    const clubs = await Club.findAll({
      attributes: ["id", "name", "clubId"],
      where: {
        clubId: data.map((d) => d.ontLenendeClubNummer),
      },
    });

    // Loans run for the season membership window: 1 July – 30 June (C950)
    const { start: startDate, end: endDate } = membershipWindow(season);

    const memberships = await ClubPlayerMembership.findAll({
      where: {
        playerId: players.map((p) => p.id),
        membershipType: ClubMembershipType.LOAN,
        // The loans of the season start in its window. Their end does not
        // matter: loans clubs enter through the frontend end on 30 June
        // 23:59:59.999 UTC, after the window, or have no end (BAD-400).
        start: { [Op.between]: [startDate, endDate] },
      },
    });

    for (const d of data) {
      const player = players.find((p) => p.memberId === `${d.Lidnummer}`);
      if (!player) {
        this.logger.error(`Player with memberId ${d.Lidnummer} not found`);
        continue;
      }

      const newClubId = clubs.find((c) => c.clubId === d.ontLenendeClubNummer)?.id;
      if (!newClubId) {
        this.logger.error(`Club ${d.ontLenendeClubNummer} not found`);
        continue;
      }

      // One loan per player per season (C950 art. 2; Badminton Vlaanderen in
      // BAD-400). The list is what counts: keep or move one loan to the club on
      // the list, confirm it, and remove the other loans of the season.
      const playerLoans = memberships.filter((m) => m.playerId === player.id);
      const kept = playerLoans.find((m) => m.clubId === newClubId) ?? playerLoans[0];

      // Remove the other loans first: (playerId, clubId, start) is unique.
      for (const other of playerLoans) {
        if (other !== kept) {
          this.logger.warn(
            `Removing the ${season} loan of player ${player.fullName} to another club`
          );
          await other.destroy();
          memberships.splice(memberships.indexOf(other), 1);
        }
      }

      if (!kept) {
        this.logger.debug(`Processing new club membership for player ${player.fullName}`);
        const membership = new ClubPlayerMembership();
        membership.playerId = player.id;
        membership.start = new Date(startDate);
        membership.end = new Date(endDate);
        membership.membershipType = ClubMembershipType.LOAN;
        membership.clubId = newClubId;
        membership.confirmed = true;
        await membership.save();
        memberships.push(membership);
        continue;
      }

      if (kept.clubId !== newClubId) {
        this.logger.warn(
          `Moving the ${season} loan of player ${player.fullName} to club ${d.ontLenendeClubNummer}`
        );
      }
      // The loan runs for the season window, Brussels time; the frontend stores
      // it in UTC.
      kept.clubId = newClubId;
      kept.start = new Date(startDate);
      kept.end = new Date(endDate);
      kept.confirmed = true;
      await kept.save();
    }
  }

  private async _readFile(file: Buffer, rows: number | undefined = undefined) {
    const workbook = XLSX.read(file, {
      dense: true,
      sheetRows: rows,
    });

    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json<Loans>(firstSheet);

    return data;
  }
}

interface Loans {
  Lidnummer: number;
  Voornaam: string;
  Naam: string;
  uitlenendeClub: string;
  uitlenendeClubNummer: number;
  ontLenendeClub: string;
  ontLenendeClubNummer: number;
}
