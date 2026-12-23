import { AdminSetting } from "@badman/backend-database";
import { CalendarDate, brusselsDayRange, storedInstant } from "@badman/utils";

export interface SettingPeriod {
  open: boolean;
  /** Midnight in Brussels of the first day, or null without a start date. */
  opensAt: Date | null;
  /** Midnight in Brussels after the last day, or null without an end date. */
  closesAt: Date | null;
}

/**
 * Whether the period an `AdminSetting` row opens is open at `now`. Used for
 * the enrollment and for moving encounters, so both read the setting the same
 * way the admin panel and the frontend do.
 *
 * - The switch (`enabled`) opens the period whatever the dates (decided in
 *   BAD-399, 2026-12-07).
 * - With the switch off the dates decide. Both are whole days in Brussels, so
 *   an end date of 22 May means up to and including 22 May 23:59 Belgian time
 *   (BAD-399). A missing date leaves that side open.
 * - With the switch off and no dates, or without a setting, it is closed.
 */
export function settingPeriod(
  setting: Pick<AdminSetting, "enabled" | "startDate" | "endDate"> | null,
  now: Date = new Date()
): SettingPeriod {
  const opensAt = setting?.startDate ? storedInstant(setting.startDate as CalendarDate) : null;
  const endDate = setting?.endDate as CalendarDate | null | undefined;
  const closesAt = endDate ? brusselsDayRange({ from: endDate, to: endDate }).endExclusive : null;

  const betweenTheDates =
    (!!opensAt || !!closesAt) && (!opensAt || now >= opensAt) && (!closesAt || now < closesAt);
  const open = !!setting && (!!setting.enabled || betweenTheDates);

  return { open, opensAt, closesAt };
}
