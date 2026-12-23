import { hasEncounterStarted } from "@badman/utils";
import { GraphQLError } from "graphql";
import { alsoRunInTimezone } from "../../../../../../jest.also-run-in-timezone";
import { ErrorCode } from "../../../utils/error-codes";
import {
  assertEncounterNotStarted,
  assertGameLeaderWindowOpen,
  assertResultEditWindowOpen,
  resultEditDeadline,
} from "./result-edit-window";

const HOUR = 60 * 60 * 1000;
const start = new Date("2026-10-24T18:00:00Z");

describe("result edit window", () => {
  it("closes 36 hours after the encounter's planned start", () => {
    expect(resultEditDeadline(start)).toEqual(new Date("2026-10-26T06:00:00Z"));
  });

  it("has no deadline for an encounter without a date", () => {
    expect(resultEditDeadline(undefined)).toBeNull();
  });

  it.each([
    ["before the encounter", new Date(start.getTime() - HOUR)],
    ["during the encounter", new Date(start.getTime() + 2 * HOUR)],
    ["at the deadline", new Date(start.getTime() + 36 * HOUR)],
  ])("is open %s", (_, now) => {
    expect(() => assertResultEditWindowOpen({ id: "enc-1", date: start }, now)).not.toThrow();
  });

  it("is open for an encounter without a date", () => {
    expect(() =>
      assertResultEditWindowOpen({ id: "enc-1", date: undefined }, new Date())
    ).not.toThrow();
  });

  it("throws RESULT_EDIT_WINDOW_CLOSED with the deadline once 36 hours have passed", () => {
    const now = new Date(start.getTime() + 36 * HOUR + 1);

    let thrown: unknown;
    try {
      assertResultEditWindowOpen({ id: "enc-1", date: start }, now);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(GraphQLError);
    expect((thrown as GraphQLError).extensions).toEqual({
      code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED,
      encounterId: "enc-1",
      deadline: "2026-10-26T06:00:00.000Z",
    });
  });
});

describe("game leader window", () => {
  const encounter = { id: "enc-1", date: start };
  const catchError = (
    now: Date,
    enc: { id: string; date?: Date; finished?: boolean } = encounter
  ) => {
    try {
      assertGameLeaderWindowOpen(enc as never, now);
    } catch (error) {
      return error as GraphQLError;
    }
    return undefined;
  };

  it.each([
    ["at the planned start", new Date(start.getTime())],
    ["during the encounter", new Date(start.getTime() + 2 * HOUR)],
    ["at start + 36h", new Date(start.getTime() + 36 * HOUR)],
  ])("is open %s", (_, now) => {
    expect(catchError(now)).toBeUndefined();
  });

  it("throws ENCOUNTER_NOT_STARTED one second before the start", () => {
    const error = catchError(new Date(start.getTime() - 1000));

    expect(error).toBeInstanceOf(GraphQLError);
    expect(error?.extensions).toEqual({
      code: ErrorCode.ENCOUNTER_NOT_STARTED,
      encounterId: "enc-1",
      startsAt: "2026-10-24T18:00:00.000Z",
    });
  });

  it("throws RESULT_EDIT_WINDOW_CLOSED after 36 hours", () => {
    const error = catchError(new Date(start.getTime() + 36 * HOUR + 1));

    expect(error?.extensions).toEqual({
      code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED,
      encounterId: "enc-1",
      deadline: "2026-10-26T06:00:00.000Z",
    });
  });

  it.each([
    ["during the encounter", new Date(start.getTime() + 2 * HOUR)],
    ["right after the start", new Date(start.getTime())],
  ])("throws ENCOUNTER_FINISHED once the encounter is finished, %s", (_, now) => {
    const error = catchError(now, { ...encounter, finished: true });

    expect(error).toBeInstanceOf(GraphQLError);
    expect(error?.extensions).toEqual({
      code: ErrorCode.ENCOUNTER_FINISHED,
      encounterId: "enc-1",
    });
  });

  it("still throws ENCOUNTER_NOT_STARTED for a finished encounter before its start", () => {
    const error = catchError(new Date(start.getTime() - 1000), { ...encounter, finished: true });

    expect(error?.extensions?.["code"]).toBe(ErrorCode.ENCOUNTER_NOT_STARTED);
  });

  it("is open while the encounter is not finished", () => {
    expect(
      catchError(new Date(start.getTime() + 2 * HOUR), { ...encounter, finished: false })
    ).toBeUndefined();
  });

  it("stays closed for an encounter without a date", () => {
    const error = catchError(new Date(), { id: "enc-1", date: undefined });

    expect(error?.extensions).toEqual({
      code: ErrorCode.ENCOUNTER_NOT_STARTED,
      encounterId: "enc-1",
      startsAt: null,
    });
  });
});

describe("encounter start (BAD-494)", () => {
  // 20:00 in Brussels, written with its offset so the test does not depend on the server timezone.
  const startsAt = new Date("2026-11-14T20:00:00+01:00");
  const encounter = { id: "enc-1", date: startsAt };

  it("has not started one minute before the planned start", () => {
    const now = new Date("2026-11-14T19:59:00+01:00");

    expect(hasEncounterStarted(encounter, now)).toBe(false);
    expect(() => assertEncounterNotStarted(encounter, now)).not.toThrow();
  });

  it("has started at the planned start", () => {
    expect(hasEncounterStarted(encounter, startsAt)).toBe(true);
  });

  it("never starts without a date", () => {
    expect(hasEncounterStarted({ id: "enc-1", date: undefined }, new Date())).toBe(false);
  });

  it("throws ENCOUNTER_STARTED with the start time once started", () => {
    let thrown: unknown;
    try {
      assertEncounterNotStarted(encounter, new Date("2026-11-14T20:30:00+01:00"));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(GraphQLError);
    expect((thrown as GraphQLError).extensions).toEqual({
      code: ErrorCode.ENCOUNTER_STARTED,
      encounterId: "enc-1",
      startsAt: "2026-11-14T19:00:00.000Z",
    });
  });
});

alsoRunInTimezone(__filename, "UTC");
