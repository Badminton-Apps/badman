import { alsoRunInTimezone } from "../../../../../../jest.also-run-in-timezone";
import { AdminSetting } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils/error-codes";
import {
  MOVING_ENCOUNTERS_SETTING_KEY,
  assertMovingEncountersOpen,
} from "./moving-encounters-window";

// Clubs move encounters only inside the one window Badminton Vlaanderen sets
// in the admin panel (BAD-423). The dates are whole days in Brussels, read the
// same way as the enrollment window.
const setting = (enabled: boolean, startDate: string | null, endDate: string | null) =>
  ({ enabled, startDate, endDate }) as AdminSetting;

// 2 November – 18 December 2026, winter time (UTC+1).
const novemberToDecember = setting(false, "2026-11-02", "2026-12-18");

describe("assertMovingEncountersOpen", () => {
  let findOne: jest.SpyInstance;

  beforeEach(() => {
    findOne = jest.spyOn(AdminSetting, "findOne").mockResolvedValue(novemberToDecember);
  });

  afterEach(() => jest.restoreAllMocks());

  const closedAt = (iso: string) =>
    assertMovingEncountersOpen(new Date(iso)).then(
      () => null,
      (e) => e
    );

  it("reads the movingEncounters setting", async () => {
    await assertMovingEncountersOpen(new Date("2026-11-15T12:00:00.000Z"));
    expect(findOne).toHaveBeenCalledWith({ where: { key: MOVING_ENCOUNTERS_SETTING_KEY } });
    expect(MOVING_ENCOUNTERS_SETTING_KEY).toBe("movingEncounters");
  });

  it("opens at midnight of the first day, Brussels time", async () => {
    // 1 November 23:59:59.999 in Brussels
    expect(await closedAt("2026-11-01T22:59:59.999Z")).toBeInstanceOf(GraphQLError);
    // 2 November 00:00 in Brussels
    expect(await closedAt("2026-11-01T23:00:00.000Z")).toBeNull();
  });

  it("stays open up to and including the last day, 23:59 Brussels time", async () => {
    // 18 December 23:59 in Brussels
    expect(await closedAt("2026-12-18T22:59:00.000Z")).toBeNull();
    expect(await closedAt("2026-12-18T22:59:59.999Z")).toBeNull();
  });

  it("closes on the day after the last day", async () => {
    // 19 December 00:00 and 13:00 in Brussels
    expect(await closedAt("2026-12-18T23:00:00.000Z")).toBeInstanceOf(GraphQLError);
    expect(await closedAt("2026-12-19T12:00:00.000Z")).toBeInstanceOf(GraphQLError);
  });

  it("refuses with DEADLINE_PASSED and the instants the window opens and closes at", async () => {
    const error = await closedAt("2026-12-20T12:00:00.000Z");
    expect(error.extensions).toEqual({
      code: ErrorCode.DEADLINE_PASSED,
      opensAt: "2026-11-01T23:00:00.000Z",
      closesAt: "2026-12-18T23:00:00.000Z",
    });
  });

  it("is open when the switch is on, outside the dates", async () => {
    findOne.mockResolvedValue(setting(true, "2026-11-02", "2026-12-18"));
    expect(await closedAt("2027-02-10T12:00:00.000Z")).toBeNull();
    expect(await closedAt("2026-10-10T12:00:00.000Z")).toBeNull();
  });

  it("is closed when the switch is off and there are no dates", async () => {
    findOne.mockResolvedValue(setting(false, null, null));
    const error = await closedAt("2026-11-15T12:00:00.000Z");
    expect(error.extensions).toEqual({
      code: ErrorCode.DEADLINE_PASSED,
      opensAt: null,
      closesAt: null,
    });
  });

  it("is closed when there is no movingEncounters setting", async () => {
    findOne.mockResolvedValue(null);
    const error = await closedAt("2026-11-15T12:00:00.000Z");
    expect(error.extensions).toMatchObject({ code: ErrorCode.DEADLINE_PASSED });
  });
});

// The window opens and closes on Brussels days, whatever the server timezone.
alsoRunInTimezone(__filename, "UTC");
