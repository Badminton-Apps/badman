import { alsoRunInTimezone } from "../../../../../../jest.also-run-in-timezone";
import { AdminSetting, Player } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils";
import {
  ENROLLMENT_AFTER_DEADLINE_CLAIMS,
  assertEnrollmentOpen,
  enrollmentPeriod,
} from "./enrollment-window";

// The enrollment setting stores calendar dates (a `date` column), which Sequelize
// returns as "YYYY-MM-DD" strings. Both days are whole days in Brussels: the
// deadline 22 May means up to and including 22 May 23:59 Belgian time
// (C320 art. 21§1, Badminton Vlaanderen in BAD-399).
const setting = (
  enabled: boolean,
  startDate: string | null,
  endDate: string | null
): Pick<AdminSetting, "enabled" | "startDate" | "endDate"> => ({ enabled, startDate, endDate });

const makeUser = (claims: string[] = []) =>
  ({
    id: "user-uuid",
    hasAnyPermission: jest.fn((asked: string[]) =>
      Promise.resolve(asked.some((c) => claims.includes(c)))
    ),
  }) as unknown as Player;

describe("enrollmentPeriod", () => {
  // Switch off: the dates decide.
  const may2027 = setting(false, "2027-05-01", "2027-05-22");

  it("stays open up to and including the last day, 23:59 Belgian time", () => {
    // 22 May 2027 23:59:59.999 in Brussels (summer time, UTC+2)
    expect(enrollmentPeriod(may2027, new Date("2027-05-22T21:59:59.999Z")).open).toBe(true);
  });

  it("closes at midnight after the last day", () => {
    // 23 May 2027 00:00 in Brussels
    expect(enrollmentPeriod(may2027, new Date("2027-05-22T22:00:00.000Z")).open).toBe(false);
  });

  it("opens at midnight of the first day, Belgian time", () => {
    expect(enrollmentPeriod(may2027, new Date("2027-04-30T21:59:59.999Z")).open).toBe(false);
    expect(enrollmentPeriod(may2027, new Date("2027-04-30T22:00:00.000Z")).open).toBe(true);
  });

  it("returns the instants it opens and closes at", () => {
    const period = enrollmentPeriod(may2027, new Date("2027-05-10T10:00:00.000Z"));
    expect(period.opensAt?.toISOString()).toBe("2027-04-30T22:00:00.000Z");
    expect(period.closesAt?.toISOString()).toBe("2027-05-22T22:00:00.000Z");
  });

  it("uses winter time for a day in winter", () => {
    const january = setting(false, null, "2027-01-15");
    expect(enrollmentPeriod(january, new Date("2027-01-15T22:59:59.999Z")).open).toBe(true);
    expect(enrollmentPeriod(january, new Date("2027-01-15T23:00:00.000Z")).open).toBe(false);
  });

  it("ends a last day on which summer time starts at midnight in Brussels", () => {
    // 28 March 2027 is the first day of summer time: the day after starts at 22:00 UTC.
    const lastDay = setting(false, null, "2027-03-28");
    expect(enrollmentPeriod(lastDay, new Date("2027-03-28T21:59:59.999Z")).open).toBe(true);
    expect(enrollmentPeriod(lastDay, new Date("2027-03-28T22:00:00.000Z")).open).toBe(false);
  });

  it("has no bound on a side without a date", () => {
    expect(enrollmentPeriod(setting(false, "2027-05-01", null), new Date("2030-01-01")).open).toBe(
      true
    );
    expect(enrollmentPeriod(setting(false, null, "2027-05-22"), new Date("2020-01-01")).open).toBe(
      true
    );
  });

  // The switch opens the enrollment whatever the dates, the way admins use it
  // (BAD-399, decided 2026-12-07).
  it("is open when the switch is on, whatever the dates", () => {
    const switchedOn = setting(true, "2027-05-01", "2027-05-22");
    expect(enrollmentPeriod(switchedOn, new Date("2027-04-01T10:00:00.000Z")).open).toBe(true);
    expect(enrollmentPeriod(switchedOn, new Date("2027-08-01T10:00:00.000Z")).open).toBe(true);
    expect(enrollmentPeriod(setting(true, null, null), new Date("2030-01-01")).open).toBe(true);
  });

  it("is closed when the switch is off and there are no dates", () => {
    expect(enrollmentPeriod(setting(false, null, null), new Date("2027-05-10")).open).toBe(false);
  });

  it("is closed when there is no enrollment setting", () => {
    expect(enrollmentPeriod(null, new Date("2027-05-10")).open).toBe(false);
  });
});

describe("assertEnrollmentOpen", () => {
  afterEach(() => jest.restoreAllMocks());

  it("lets a club through while the enrollment is open", async () => {
    jest
      .spyOn(AdminSetting, "findOne")
      .mockResolvedValue(setting(false, "2027-05-01", "2027-05-22") as AdminSetting);

    await expect(
      assertEnrollmentOpen(makeUser(["club-1_edit:club"]), new Date("2027-05-22T12:00:00.000Z"))
    ).resolves.toBeUndefined();
  });

  it("refuses a club after the deadline with ENROLLMENT_CLOSED", async () => {
    jest
      .spyOn(AdminSetting, "findOne")
      .mockResolvedValue(setting(false, "2027-05-01", "2027-05-22") as AdminSetting);

    const error = await assertEnrollmentOpen(
      makeUser(["club-1_edit:club"]),
      new Date("2027-05-23T08:00:00.000Z")
    ).catch((e) => e);

    expect(error).toBeInstanceOf(GraphQLError);
    expect(error.extensions).toEqual({
      code: ErrorCode.ENROLLMENT_CLOSED,
      opensAt: "2027-04-30T22:00:00.000Z",
      closesAt: "2027-05-22T22:00:00.000Z",
    });
  });

  it("refuses a club when there is no enrollment setting", async () => {
    jest.spyOn(AdminSetting, "findOne").mockResolvedValue(null);

    await expect(
      assertEnrollmentOpen(makeUser(["club-1_edit:club"]), new Date("2027-05-10"))
    ).rejects.toMatchObject({
      extensions: { code: ErrorCode.ENROLLMENT_CLOSED, opensAt: null, closesAt: null },
    });
  });

  it.each(ENROLLMENT_AFTER_DEADLINE_CLAIMS.map((claim) => claim.name))(
    "lets Badminton Vlaanderen (%s) change enrollments after the deadline",
    async (claim) => {
      const findOne = jest
        .spyOn(AdminSetting, "findOne")
        .mockResolvedValue(setting(false, "2027-05-01", "2027-05-22") as AdminSetting);
      const user = makeUser([claim]);

      await expect(
        assertEnrollmentOpen(user, new Date("2027-08-01T08:00:00.000Z"))
      ).resolves.toBeUndefined();
      expect(user.hasAnyPermission).toHaveBeenCalledWith([
        "change:enrollment",
        "edit:competition",
        "edit-any:club",
      ]);
      expect(findOne).not.toHaveBeenCalled();
    }
  );
});

// Enrollment opens and closes on Brussels days, whatever the server timezone.
alsoRunInTimezone(__filename, "UTC");
