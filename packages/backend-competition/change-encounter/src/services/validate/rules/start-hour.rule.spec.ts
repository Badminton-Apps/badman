import { alsoRunInTimezone } from "../../../../../../../jest.also-run-in-timezone";
import { EncounterCompetition } from "@badman/backend-database";
import { EncounterValidationData } from "../../../models";
import { StartHourRule } from "./start-hour.rule";

// C320 art. 70; Badminton Vlaanderen (S5-V6): an encounter starts between
// 19:00 and 21:00 on a weekday and between 09:00 and 21:00 at the weekend,
// Brussels time, both edges included. A warning for now (BAD-496).
const ENCOUNTER_ID = "enc-1";

// November 2026 is winter time in Brussels (UTC+1).
const brussels = (local: string) => new Date(`${local}+01:00`);

const data = (
  suggested: Date[] | undefined,
  current: Date = brussels("2026-11-17T20:00:00")
): EncounterValidationData => ({
  encounter: { id: ENCOUNTER_ID, date: current, locationId: "loc-1" } as EncounterCompetition,
  suggestedDates: suggested?.map((date) => ({ date, locationId: "loc-1" })),
  locations: [],
  encountersSem1: [],
  encountersSem2: [],
  draw: {} as never,
  season: 2026,
  semseter1: true,
  index: 0,
});

describe("StartHourRule", () => {
  const rule = new StartHourRule();

  const warningsFor = async (local: string) => {
    const result = await rule.validate(data([brussels(local)]));
    expect(result.errors).toEqual([]);
    return result.warnings ?? [];
  };

  it.each([
    ["Tuesday 24 November 2026 19:00", "2026-11-24T19:00:00"],
    ["Tuesday 24 November 2026 21:00", "2026-11-24T21:00:00"],
    ["Saturday 28 November 2026 09:00", "2026-11-28T09:00:00"],
    ["Sunday 29 November 2026 21:00", "2026-11-29T21:00:00"],
  ])("accepts %s", async (_label, local) => {
    expect(await warningsFor(local)).toEqual([]);
  });

  it("warns for Tuesday 24 November 2026 21:30", async () => {
    expect(await warningsFor("2026-11-24T21:30:00")).toEqual([
      {
        message: "all.competition.change-encounter.errors.start-hour",
        params: {
          encounterId: ENCOUNTER_ID,
          date: brussels("2026-11-24T21:30:00"),
          startTime: "21:30",
          dayOfWeek: "tuesday",
          from: "19:00",
          to: "21:00",
        },
      },
    ]);
  });

  it("warns for Tuesday 24 November 2026 18:59", async () => {
    expect(await warningsFor("2026-11-24T18:59:00")).toHaveLength(1);
  });

  it("warns for Saturday 28 November 2026 08:30, with the weekend hours", async () => {
    expect(await warningsFor("2026-11-28T08:30:00")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({
          startTime: "08:30",
          dayOfWeek: "saturday",
          from: "09:00",
          to: "21:00",
        }),
      }),
    ]);
  });

  it("warns for Friday 27 November 2026 22:30, a weekday", async () => {
    expect(await warningsFor("2026-11-27T22:30:00")).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ startTime: "22:30", dayOfWeek: "friday", from: "19:00" }),
      }),
    ]);
  });

  it("reads the time in Brussels in summer time too", async () => {
    // Saturday 26 September 2026 09:00 in Brussels is 07:00 UTC (UTC+2)
    const result = await rule.validate(data([new Date("2026-09-26T07:00:00.000Z")]));
    expect(result.warnings).toEqual([]);
  });

  it("warns once per proposed date outside the hours", async () => {
    const result = await rule.validate(
      data([
        brussels("2026-11-24T21:30:00"),
        brussels("2026-11-24T20:00:00"),
        brussels("2026-11-28T08:30:00"),
      ])
    );
    expect(result.warnings?.map((w) => w.params?.startTime)).toEqual(["21:30", "08:30"]);
  });

  it("does not check the encounter's current date", async () => {
    const lateEncounter = brussels("2026-11-27T22:30:00");
    expect((await rule.validate(data(undefined, lateEncounter))).warnings).toEqual([]);
    expect((await rule.validate(data([], lateEncounter))).warnings).toEqual([]);
  });

  it("never refuses a date: no errors", async () => {
    const result = await rule.validate(data([brussels("2026-11-27T22:30:00")]));
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

// The start hour is read in Brussels, whatever the server timezone.
alsoRunInTimezone(__filename, "UTC");
