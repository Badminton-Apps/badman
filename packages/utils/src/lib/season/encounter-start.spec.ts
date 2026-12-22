import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import { hasEncounterStarted } from "./encounter-start";

describe(`hasEncounterStarted (process TZ ${process.env["TZ"]})`, () => {
  // 20:00 in Brussels, written with its offset so the test does not depend on the server timezone.
  const startsAt = new Date("2026-11-14T20:00:00+01:00");

  it("has not started one minute before the planned start", () => {
    expect(hasEncounterStarted({ date: startsAt }, new Date("2026-11-14T19:59:00+01:00"))).toBe(
      false
    );
  });

  it("has started at the planned start", () => {
    expect(hasEncounterStarted({ date: startsAt }, startsAt)).toBe(true);
  });

  it("accepts a date as a string", () => {
    expect(hasEncounterStarted({ date: startsAt.toISOString() }, startsAt)).toBe(true);
  });

  it("never starts without a date", () => {
    expect(hasEncounterStarted({ date: undefined }, new Date())).toBe(false);
    expect(hasEncounterStarted({ date: null }, new Date())).toBe(false);
  });
});

alsoRunInTimezone(__filename, "UTC");
