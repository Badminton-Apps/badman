import { EncounterCompetition } from "@badman/backend-database";
import { LevelType, SubEventTypeEnum } from "@badman/utils";
import { Test, TestingModule } from "@nestjs/testing";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils/error-codes";
import { CompetitionCalendarResolver, WeekCompetitionType } from "./competition-calendar.resolver";

const ENCOUNTER_ID = "0b9e1b8e-6f5a-4c3e-9d2a-1f2e3d4c5b6a";

describe("CompetitionCalendarResolver", () => {
  let resolver: CompetitionCalendarResolver;

  const encounterWith = (
    level: LevelType | null,
    eventType: SubEventTypeEnum | null,
    eventSeason: number | null = 2026,
    date = new Date("2026-11-14T18:00:00Z")
  ) =>
    ({
      id: ENCOUNTER_ID,
      date,
      drawCompetition: {
        subEventCompetition: {
          eventType,
          eventCompetition: eventSeason === null ? null : { season: eventSeason, type: level },
        },
      },
    }) as unknown as EncounterCompetition;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [CompetitionCalendarResolver],
    }).compile();
    resolver = module.get(CompetitionCalendarResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("for a season", () => {
    it("returns the season's weeks and holidays, without an encounter competition", async () => {
      const findByPk = jest.spyOn(EncounterCompetition, "findByPk");

      const calendar = await resolver.competitionCalendar(2026, undefined);

      expect(findByPk).not.toHaveBeenCalled();
      expect(calendar.season).toBe(2026);
      expect(calendar.encounterCompetition).toBeNull();
      expect(calendar.weeks[0]).toEqual({
        year: 2026,
        week: 36,
        start: "2026-08-31",
        competition: WeekCompetitionType.MIXED,
      });
      expect(calendar.weeks).toHaveLength(35);
      expect(calendar.weeks.find((w) => w.week === 47 && w.year === 2026)?.competition).toBe(
        WeekCompetitionType.MEN_WOMEN
      );
      expect(calendar.holidays.map((h) => h.date)).toEqual([
        "2026-11-11",
        "2026-12-24",
        "2026-12-25",
        "2026-12-31",
        "2027-01-01",
        "2027-03-28",
        "2027-03-29",
      ]);
      expect(calendar.holidays[1]).toEqual({ date: "2026-12-24", holiday: "christmas-eve" });
    });

    it("refuses a call without a season and without an encounter", async () => {
      await expect(resolver.competitionCalendar(undefined, undefined)).rejects.toMatchObject({
        extensions: { code: ErrorCode.BAD_USER_INPUT },
      });
    });

    it("refuses an invalid season", async () => {
      const error = await resolver.competitionCalendar(-1, undefined).catch((e) => e);
      expect(error).toBeInstanceOf(GraphQLError);
      expect(error.extensions).toMatchObject({ code: ErrorCode.BAD_USER_INPUT, field: "season" });
    });
  });

  describe("for an encounter", () => {
    it("uses the event's season and gives the encounter's week competition", async () => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(encounterWith(LevelType.PROV, SubEventTypeEnum.MX, 2025));

      const calendar = await resolver.competitionCalendar(undefined, ENCOUNTER_ID);

      expect(calendar.season).toBe(2025);
      expect(calendar.encounterCompetition).toBe(WeekCompetitionType.MIXED);
      // 1 September 2025 is a Monday
      expect(calendar.weeks[0].start).toBe("2025-09-01");
    });

    it("gives men's and women's for a league M or F encounter", async () => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(encounterWith(LevelType.LIGA, SubEventTypeEnum.F));

      const calendar = await resolver.competitionCalendar(undefined, ENCOUNTER_ID);

      expect(calendar.encounterCompetition).toBe(WeekCompetitionType.MEN_WOMEN);
    });

    it.each([
      ["a national event (MX sub-event)", LevelType.NATIONAL, SubEventTypeEnum.MX],
      ["an event without a level", null, SubEventTypeEnum.M],
    ])("gives no week competition for %s", async (_label, level, type) => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounterWith(level, type));

      const calendar = await resolver.competitionCalendar(undefined, ENCOUNTER_ID);

      expect(calendar.encounterCompetition).toBeNull();
      expect(calendar.weeks.length).toBeGreaterThan(0);
    });

    it("falls back to the encounter date's season when the event is missing", async () => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(
          encounterWith(null, SubEventTypeEnum.MX, null, new Date("2027-02-06T13:00:00Z"))
        );

      const calendar = await resolver.competitionCalendar(undefined, ENCOUNTER_ID);

      expect(calendar.season).toBe(2026);
      expect(calendar.encounterCompetition).toBeNull();
    });

    it("lets the encounter decide the season over a season argument", async () => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(encounterWith(LevelType.PROV, SubEventTypeEnum.M, 2026));

      const calendar = await resolver.competitionCalendar(2030, ENCOUNTER_ID);

      expect(calendar.season).toBe(2026);
    });

    it("loads only what it needs", async () => {
      const findByPk = jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(encounterWith(LevelType.PROV, SubEventTypeEnum.M));

      await resolver.competitionCalendar(undefined, ENCOUNTER_ID);

      expect(findByPk).toHaveBeenCalledTimes(1);
      const options = findByPk.mock.calls[0][1] as { attributes: string[]; include: unknown[] };
      expect(options.attributes).toEqual(["id", "date", "drawId"]);
      expect(JSON.stringify(options.include)).toContain('"eventType"');
      expect(JSON.stringify(options.include)).toContain('"type"');
      expect(JSON.stringify(options.include)).toContain('"season"');
    });

    it("refuses an encounter id that is not a UUID", async () => {
      const findByPk = jest.spyOn(EncounterCompetition, "findByPk");

      await expect(resolver.competitionCalendar(undefined, "not-a-uuid")).rejects.toMatchObject({
        extensions: { code: ErrorCode.BAD_USER_INPUT },
      });
      expect(findByPk).not.toHaveBeenCalled();
    });

    it("gives ENCOUNTER_NOT_FOUND for an unknown encounter", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);

      await expect(resolver.competitionCalendar(undefined, ENCOUNTER_ID)).rejects.toMatchObject({
        extensions: { code: ErrorCode.ENCOUNTER_NOT_FOUND },
      });
    });
  });
});
