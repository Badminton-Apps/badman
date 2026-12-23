import { Public } from "@badman/backend-authorization";
import { EncounterCompetition, Location, Team } from "@badman/backend-database";
import { Controller, Get, Logger, Query, Res } from "@nestjs/common";
import { FastifyReply } from "fastify";
import { ICalCalendar } from "ical-generator";
import moment from "moment";
import { Op } from "sequelize";

// A team's schedule is public (C320).
@Public()
@Controller("calendar")
export class CalendarController {
  private readonly logger = new Logger(CalendarController.name);

  @Get("team")
  async generateCalendarLink(
    @Query() query: { teamId: string; linkId: string },
    @Res() res: FastifyReply
  ) {
    if (!query.teamId && !query.linkId) {
      return res.type("text/plain").status(400).send("Invalid team or link id");
    }

    const team = query.teamId
      ? await Team.findByPk(query.teamId)
      : await Team.findAll({ where: { link: query.linkId } });

    if (!team) {
      return res.type("text/plain").status(404).send("Team not found");
    }

    const ids = Array.isArray(team) ? team.map((t) => t.id) : [team.id];
    const teamName = Array.isArray(team) ? team[0].name : team.name;

    const encounters = await EncounterCompetition.findAll({
      where: {
        [Op.or]: [{ homeTeamId: ids }, { awayTeamId: ids }],
      },
      // The location and teams read deleted rows too: a deleted team keeps its encounters (BAD-475).
      include: [
        {
          model: Location,
          as: "location",
          paranoid: false,
        },
        {
          model: Team,
          as: "home",
          paranoid: false,
        },
        {
          model: Team,
          as: "away",
          paranoid: false,
        },
      ],
    });

    this.logger.log(`found ${encounters.length} encounters`);

    const events = encounters.map((enc) => ({
      title: `${enc.home.name} vs ${enc.away.name}`,
      startTime: enc.date,
      endTime: moment(enc.date).add(3, "hours").toDate(),
      description: `${enc.home.name} vs ${enc.away.name} on ${moment(enc.date).format("DD/MM/YYYY")}`,
      location: enc.location,
    }));

    const calendar = new ICalCalendar({
      name: teamName,
    });

    events.forEach((event) => {
      calendar.createEvent({
        timezone: "Europe/Brussels",
        start: event.startTime,
        end: event.endTime,
        summary: event.title,
        description: event.description,
        location: {
          title: event.location.name,
          address: event.location.address,
          // geo: {
          //   lat: event.location.coordinates.
          // }
        },
      });
    });

    res.header("Content-Type", "text/calendar; charset=utf-8");
    res.header("Content-Disposition", `attachment; filename="calendar-${teamName}.ics"`);
    return res.send(calendar.toString());
  }
}
