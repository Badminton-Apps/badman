import { holds, Permission } from "@badman/backend-authorization";
import { AdminSetting, Player } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils/error-codes";
import { SettingPeriod, settingPeriod } from "../../setting/setting-period";

/** The `AdminSetting` row that opens and closes the enrollment. */
export const ENROLLMENT_SETTING_KEY = "enrollment";

/**
 * Badminton Vlaanderen staff: they may still create teams and enrollments after
 * the deadline. After the deadline the sports committee decides on late changes
 * and Badminton Vlaanderen enters them (C320 art. 22§1; BAD-399).
 */
export const ENROLLMENT_AFTER_DEADLINE_CLAIMS = [
  Permission.ChangeEnrollment,
  Permission.EditCompetition,
  Permission.EditAnyClub,
];

export type EnrollmentPeriod = SettingPeriod;

/**
 * Whether the enrollment is open at `now`, from the enrollment setting
 * (`settingPeriod`).
 *
 * - The switch (`enabled`) opens the enrollment whatever the dates. Admins use
 *   it that way (decided in BAD-399, 2026-12-07); the frontend reads the
 *   setting the same way.
 * - With the switch off the dates decide. Both are whole days in Brussels, so
 *   the deadline 22 May means up to and including 22 May 23:59 Belgian time,
 *   the same for every competition (C320 art. 21§1; Badminton Vlaanderen in
 *   BAD-399). A missing date leaves that side open.
 * - With the switch off and no dates, or without a setting, it is closed.
 */
export function enrollmentPeriod(
  setting: Pick<AdminSetting, "enabled" | "startDate" | "endDate"> | null,
  now: Date = new Date()
): EnrollmentPeriod {
  return settingPeriod(setting, now);
}

/**
 * Throws ENROLLMENT_CLOSED unless the enrollment is open or the user is
 * Badminton Vlaanderen staff. Every way of creating teams or enrollments calls
 * this, so the deadline is the same for all of them.
 */
export async function assertEnrollmentOpen(user: Player, now: Date = new Date()): Promise<void> {
  if (await holds(user, ...ENROLLMENT_AFTER_DEADLINE_CLAIMS)) {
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
