import { alsoRunInTimezone } from "../../../../../../../jest.also-run-in-timezone";
import { DrawCompetition, EncounterCompetition } from "@badman/backend-database";
import { LevelType, SubEventTypeEnum } from "@badman/utils";
import { EncounterValidationData } from "../../../models";
import { CompetitionWeekRule } from "./competition-week.rule";

// C320 art. 26§6: in 2026-27 the mixed competition plays in the even ISO weeks
// and the men's and women's competition in the odd weeks. Badminton Vlaanderen
// (S5-V7, S5-V17): a move to a week of the other competition is allowed, with a
// warning, both ways. The split is for the Flemish competition: provincial and
// league events only.
const ENCOUNTER_ID = "enc-1";

// November and December 2026 are winter time in Brussels (UTC+1).
const brussels = (local: string) => new Date(`${local}+01:00`);

const data = (
  eventType: SubEventTypeEnum | undefined,
  current: Date,
  suggested?: Date[],
  level: LevelType | null = LevelType.PROV
): EncounterValidationData => ({
  encounter: { id: ENCOUNTER_ID, date: current } as EncounterCompetition,
  suggestedDates: suggested?.map((date) => ({ date, locationId: "loc-1" })),
  locations: [],
  encountersSem1: [],
  encountersSem2: [],
  draw: {
    subEventCompetition: { eventType, eventCompetition: { type: level } },
  } as unknown as DrawCompetition,
  season: 2026,
  semseter1: true,
  index: 0,
});

describe("CompetitionWeekRule", () => {
  const rule = new CompetitionWeekRule();

  describe("S5-T11: a mixed encounter of Saturday 14 November 2026 (week 46)", () => {
    const current = brussels("2026-11-14T19:00:00");

    it("moves to Saturday 28 November 2026 (week 48, mixed) without a warning", async () => {
      const result = await rule.validate(
        data(SubEventTypeEnum.MX, current, [brussels("2026-11-28T19:00:00")])
      );
      expect(result).toEqual({ valid: true, errors: [], warnings: [] });
    });

    it("moves to Saturday 5 December 2026 (week 49, men's and women's) with a warning", async () => {
      const date = brussels("2026-12-05T19:00:00");
      const result = await rule.validate(data(SubEventTypeEnum.MX, current, [date]));
      expect(result).toEqual({
        valid: true,
        errors: [],
        warnings: [
          {
            message: "all.competition.change-encounter.errors.men-women-week",
            params: {
              encounterId: ENCOUNTER_ID,
              date,
              week: 49,
              weekCompetition: "men-women",
              encounterCompetition: "mixed",
            },
          },
        ],
      });
    });
  });

  describe("S5-T12: a men's encounter of Saturday 21 November 2026 (week 47)", () => {
    it("moves to Saturday 28 November 2026 (week 48, mixed) with a warning", async () => {
      const date = brussels("2026-11-28T19:00:00");
      const result = await rule.validate(
        data(SubEventTypeEnum.M, brussels("2026-11-21T19:00:00"), [date])
      );
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([
        {
          message: "all.competition.change-encounter.errors.mixed-week",
          params: {
            encounterId: ENCOUNTER_ID,
            date,
            week: 48,
            weekCompetition: "mixed",
            encounterCompetition: "men-women",
          },
        },
      ]);
    });
  });

  it("S5-T19: a mixed encounter proposed on Saturday 21 November 2026 (week 47) gets the week warning", async () => {
    const result = await rule.validate(
      data(SubEventTypeEnum.MX, brussels("2026-11-14T19:00:00"), [brussels("2026-11-21T19:00:00")])
    );
    expect(result.warnings?.map((w) => w.message)).toEqual([
      "all.competition.change-encounter.errors.men-women-week",
    ]);
  });

  it("warns for a women's encounter in a mixed week", async () => {
    const result = await rule.validate(
      data(SubEventTypeEnum.F, brussels("2026-11-21T19:00:00"), [brussels("2026-11-28T19:00:00")])
    );
    expect(result.warnings?.map((w) => w.message)).toEqual([
      "all.competition.change-encounter.errors.mixed-week",
    ]);
  });

  it("warns once per suggested date in a week of the other competition", async () => {
    const result = await rule.validate(
      data(SubEventTypeEnum.MX, brussels("2026-11-14T19:00:00"), [
        brussels("2026-11-21T19:00:00"), // week 47
        brussels("2026-11-28T19:00:00"), // week 48
        brussels("2026-12-05T19:00:00"), // week 49
      ])
    );
    expect(result.warnings?.map((w) => (w.params as { week: number }).week)).toEqual([47, 49]);
  });

  it("reads the week on the Brussels calendar", async () => {
    // Monday 30 November 2026 00:30 Brussels (week 49) is Sunday 23:30 UTC (week 48)
    const result = await rule.validate(
      data(SubEventTypeEnum.MX, brussels("2026-11-14T19:00:00"), [brussels("2026-11-30T00:30:00")])
    );
    expect(result.warnings?.map((w) => (w.params as { week: number }).week)).toEqual([49]);
  });

  it("checks league events too", async () => {
    const result = await rule.validate(
      data(
        SubEventTypeEnum.MX,
        brussels("2026-11-14T19:00:00"),
        [brussels("2026-11-21T19:00:00")],
        LevelType.LIGA
      )
    );
    expect(result.warnings?.map((w) => w.message)).toEqual([
      "all.competition.change-encounter.errors.men-women-week",
    ]);
  });

  // As production has them: the sync gives national events MX sub-events.
  it("does not check a national event with a mixed sub-event", async () => {
    const result = await rule.validate(
      data(
        SubEventTypeEnum.MX,
        brussels("2026-11-14T19:00:00"),
        [brussels("2026-11-21T19:00:00")],
        LevelType.NATIONAL
      )
    );
    expect(result).toEqual({ valid: true, errors: [], warnings: [] });
  });

  // Youth and recreational competitions have no level.
  it("does not check an event without a level", async () => {
    const result = await rule.validate(
      data(
        SubEventTypeEnum.M,
        brussels("2026-11-21T19:00:00"),
        [brussels("2026-11-28T19:00:00")],
        null
      )
    );
    expect(result).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it("does not check a sub-event without a type", async () => {
    const result = await rule.validate(
      data(undefined, brussels("2026-11-14T19:00:00"), [brussels("2026-11-21T19:00:00")])
    );
    expect(result.warnings).toEqual([]);
  });

  it("does not check the current date when no date is suggested", async () => {
    const result = await rule.validate(data(SubEventTypeEnum.MX, brussels("2026-11-21T19:00:00")));
    expect(result).toEqual({ valid: true, errors: [], warnings: [] });
  });
});

alsoRunInTimezone(__filename, "UTC");
