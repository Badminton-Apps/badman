import { alsoRunInTimezone } from "../../../../../../../jest.also-run-in-timezone";
import { EncounterCompetition } from "@badman/backend-database";
import { EncounterValidationData } from "../../../models";
import { HolidayRule } from "./holiday.rule";

// Badminton Vlaanderen (S5-V8, S5-V16): most sports halls are closed on public
// holidays. A proposed date on one is allowed, with a warning.
const ENCOUNTER_ID = "enc-1";

const brussels = (local: string, offset: "+01:00" | "+02:00" = "+01:00") =>
  new Date(`${local}${offset}`);

const data = (current: Date, suggested?: Date[]): EncounterValidationData => ({
  encounter: { id: ENCOUNTER_ID, date: current } as EncounterCompetition,
  suggestedDates: suggested?.map((date) => ({ date, locationId: "loc-1" })),
  locations: [],
  encountersSem1: [],
  encountersSem2: [],
  draw: {} as never,
  season: 2026,
  semseter1: true,
  index: 0,
});

describe("HolidayRule", () => {
  const rule = new HolidayRule();
  const current = brussels("2026-11-17T20:00:00");

  it("S5-T20: warns for Wednesday 11 November 2026 (Armistice) and lets the move through", async () => {
    const date = brussels("2026-11-11T20:00:00");
    const result = await rule.validate(data(current, [date]));
    expect(result).toEqual({
      valid: true,
      errors: [],
      warnings: [
        {
          message: "all.competition.change-encounter.errors.holiday",
          params: { encounterId: ENCOUNTER_ID, date, holiday: "armistice" },
        },
      ],
    });
  });

  it("warns for Easter Monday 29 March 2027", async () => {
    const result = await rule.validate(data(current, [brussels("2027-03-29T14:00:00", "+02:00")]));
    expect(result.warnings?.map((w) => (w.params as { holiday: string }).holiday)).toEqual([
      "easter-monday",
    ]);
  });

  it("does not warn for an ordinary day", async () => {
    const result = await rule.validate(data(current, [brussels("2026-11-28T19:00:00")]));
    expect(result).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it("reads the day on the Brussels calendar", async () => {
    // 11 November 2026 00:30 Brussels is 10 November 23:30 UTC
    const result = await rule.validate(data(current, [brussels("2026-11-11T00:30:00")]));
    expect(result.warnings).toHaveLength(1);
  });

  it("does not check the current date when no date is suggested", async () => {
    const result = await rule.validate(data(brussels("2026-11-11T20:00:00")));
    expect(result).toEqual({ valid: true, errors: [], warnings: [] });
  });
});

alsoRunInTimezone(__filename, "UTC");
