import { EncounterCompetition } from "@badman/backend-database";
import {
  CompetitionHoliday,
  competitionHolidays,
  competitionWeeks,
  encounterSeason,
  encounterWeekCompetition,
  WeekCompetition,
} from "@badman/utils";
import {
  Args,
  Field,
  ID,
  Int,
  ObjectType,
  Query,
  registerEnumType,
  Resolver,
} from "@nestjs/graphql";
import { GraphQLError } from "graphql";
import { assertUUID } from "../../../utils/assert-uuid";
import { ErrorCode } from "../../../utils/error-codes";

/** The competition a week belongs to (C320 art. 26§6). */
export enum WeekCompetitionType {
  MIXED = "MIXED",
  MEN_WOMEN = "MEN_WOMEN",
}

registerEnumType(WeekCompetitionType, {
  name: "WeekCompetition",
  description: "The competition that plays in a week: the mixed or the men's and women's",
});

const WEEK_COMPETITION_TYPES: Record<WeekCompetition, WeekCompetitionType> = {
  mixed: WeekCompetitionType.MIXED,
  "men-women": WeekCompetitionType.MEN_WOMEN,
};

@ObjectType("CompetitionWeek")
export class CompetitionWeekObject {
  @Field(() => Int, { description: "ISO week-numbering year" })
  year!: number;

  @Field(() => Int, { description: "ISO week" })
  week!: number;

  @Field(() => String, { description: "The Monday the week starts on, YYYY-MM-DD" })
  start!: string;

  @Field(() => WeekCompetitionType)
  competition!: WeekCompetitionType;
}

@ObjectType("CompetitionHolidayDate")
export class CompetitionHolidayDateObject {
  @Field(() => String, { description: "YYYY-MM-DD" })
  date!: string;

  @Field(() => String, {
    description:
      "armistice, christmas-eve, christmas, new-years-eve, new-year, easter or easter-monday",
  })
  holiday!: CompetitionHoliday;
}

@ObjectType("CompetitionCalendar")
export class CompetitionCalendarObject {
  @Field(() => Int)
  season!: number;

  @Field(() => WeekCompetitionType, {
    nullable: true,
    description:
      "The competition the encounter plays in. Null without an encounter, and for encounters the week split does not apply to (national events, events without a level).",
  })
  encounterCompetition!: WeekCompetitionType | null;

  @Field(() => [CompetitionWeekObject], {
    description:
      "Every week of the competition season, from the week of 1 September up to the week of 30 April",
  })
  weeks!: CompetitionWeekObject[];

  @Field(() => [CompetitionHolidayDateObject], {
    description:
      "The public holidays and holiday eves in the competition season. Competition is allowed; most halls are closed.",
  })
  holidays!: CompetitionHolidayDateObject[];
}

/**
 * The competition calendar for the calendar where a club picks a new date for
 * an encounter (BAD-498): which competition plays in each week, and the
 * holidays. The rules stay in the season module (`competitionWeeks`,
 * `competitionHolidays`, `encounterWeekCompetition`), so the frontend does not
 * copy them. Public: it holds no personal data.
 */
@Resolver(() => CompetitionCalendarObject)
export class CompetitionCalendarResolver {
  @Query(() => CompetitionCalendarObject, {
    description:
      "The competition weeks and holidays of a season. With an encounter, the season is the encounter's and encounterCompetition tells which weeks are its own.",
  })
  async competitionCalendar(
    @Args("season", { type: () => Int, nullable: true }) season?: number,
    @Args("encounterId", { type: () => ID, nullable: true }) encounterId?: string
  ): Promise<CompetitionCalendarObject> {
    let calendarSeason = season;
    let encounterCompetition: WeekCompetitionType | null = null;

    if (encounterId) {
      assertUUID(encounterId, "encounterId");
      const encounter = await EncounterCompetition.findByPk(encounterId, {
        attributes: ["id", "date", "drawId"],
        include: [
          {
            association: "drawCompetition",
            attributes: ["id"],
            include: [
              {
                association: "subEventCompetition",
                attributes: ["id", "eventType"],
                include: [
                  { association: "eventCompetition", attributes: ["id", "season", "type"] },
                ],
              },
            ],
          },
        ],
      });
      if (!encounter) {
        throw new GraphQLError(`Encounter not found: ${encounterId}`, {
          extensions: { code: ErrorCode.ENCOUNTER_NOT_FOUND },
        });
      }

      const subEvent = encounter.drawCompetition?.subEventCompetition;
      const event = subEvent?.eventCompetition;
      calendarSeason = event?.season ?? encounterSeason(encounter.date ?? new Date());
      const competition = encounterWeekCompetition(event?.type, subEvent?.eventType);
      encounterCompetition = competition ? WEEK_COMPETITION_TYPES[competition] : null;
    }

    if (calendarSeason === undefined || calendarSeason === null) {
      throw new GraphQLError("Give a season or an encounter", {
        extensions: { code: ErrorCode.BAD_USER_INPUT, field: "season" },
      });
    }

    // A four-digit year: the calendar dates are written as YYYY-MM-DD.
    if (!Number.isInteger(calendarSeason) || calendarSeason < 1000 || calendarSeason > 9998) {
      throw new GraphQLError(`Not a valid season: ${calendarSeason}`, {
        extensions: { code: ErrorCode.BAD_USER_INPUT, field: "season" },
      });
    }

    const weeks = competitionWeeks(calendarSeason);
    return {
      season: calendarSeason,
      encounterCompetition,
      weeks: weeks.map((week) => ({
        ...week,
        competition: WEEK_COMPETITION_TYPES[week.competition],
      })),
      holidays: competitionHolidays(calendarSeason),
    };
  }
}
