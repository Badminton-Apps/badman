import { AdminSetting, Player } from "@badman/backend-database";
import { CalendarDate, brusselsDayRange, storedInstant } from "@badman/utils";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils/error-codes";

/** The `AdminSetting` row that opens and closes the enrollment. */
export const ENROLLMENT_SETTING_KEY = "enrollment";

/**
 * Badminton Vlaanderen staff: they may still create teams and enrollments after
 * the deadline. After the deadline the sports committee decides on late changes
 * and Badminton Vlaanderen enters them (C320 art. 22§1; BAD-399).
 */
export const ENROLLMENT_AFTER_DEADLINE_CLAIMS = [
  "change:enrollment",
  "edit:competition",
  "edit-any:club",
];

export interface EnrollmentPeriod {
  open: boolean;
  /** Midnight in Brussels of the first day, or null without a start date. */
  opensAt: Date | null;
  /** Midnight in Brussels after the last day, or null without an end date. */
  closesAt: Date | null;
}

/**
 * Whether the enrollment is open at `now`, from the enrollment setting.
 *
 * The setting holds calendar dates. Both are whole days in Brussels, so the
 * deadline 22 May means up to and including 22 May 23:59 Belgian time, the
 * same for every competition (C320 art. 21§1; Badminton Vlaanderen in
 * BAD-399). Without a setting, or with the setting disabled, the enrollment is
 * closed.
 */
export function enrollmentPeriod(
  setting: Pick<AdminSetting, "enabled" | "startDate" | "endDate"> | null,
  now: Date = new Date()
): EnrollmentPeriod {
  const opensAt = setting?.startDate ? storedInstant(setting.startDate as CalendarDate) : null;
  const endDate = setting?.endDate as CalendarDate | null | undefined;
  const closesAt = endDate ? brusselsDayRange({ from: endDate, to: endDate }).endExclusive : null;

  const open = !!setting?.enabled && (!opensAt || now >= opensAt) && (!closesAt || now < closesAt);

  return { open, opensAt, closesAt };
}

/**
 * Throws ENROLLMENT_CLOSED unless the enrollment is open or the user is
 * Badminton Vlaanderen staff. Every way of creating teams or enrollments calls
 * this, so the deadline is the same for all of them.
 */
export async function assertEnrollmentOpen(user: Player, now: Date = new Date()): Promise<void> {
  if (await user.hasAnyPermission(ENROLLMENT_AFTER_DEADLINE_CLAIMS)) {
    return;
  }

  const setting = await AdminSetting.findOne({ where: { key: ENROLLMENT_SETTING_KEY } });
  const { open, opensAt, closesAt } = enrollmentPeriod(setting, now);
  if (open) {
    return;
  }

  throw new GraphQLError("Enrollment is currently closed", {
    extensions: {
      code: ErrorCode.ENROLLMENT_CLOSED,
      opensAt: opensAt?.toISOString() ?? null,
      closesAt: closesAt?.toISOString() ?? null,
    },
  });
}
