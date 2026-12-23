import { AdminSetting } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils/error-codes";
import { settingPeriod } from "../../setting/setting-period";

/** The `AdminSetting` row that opens and closes moving encounters. */
export const MOVING_ENCOUNTERS_SETTING_KEY = "movingEncounters";

/**
 * Throws DEADLINE_PASSED unless clubs may move encounters now.
 *
 * Badminton Vlaanderen sets one window for all competitions in the admin panel
 * (BAD-423): open while the switch is on, or from the first day 00:00 up to and
 * including the last day 23:59, Brussels time (`settingPeriod`). Proposing,
 * accepting and confirming a new date all need it. The per-competition
 * deadlines on `EventCompetition` are no longer used. Badminton Vlaanderen
 * moves encounters directly with `adminChangeEncounterDate`, which does not
 * check the window.
 */
export async function assertMovingEncountersOpen(now: Date = new Date()): Promise<void> {
  const setting = await AdminSetting.findOne({ where: { key: MOVING_ENCOUNTERS_SETTING_KEY } });
  const { open, opensAt, closesAt } = settingPeriod(setting, now);
  if (open) {
    return;
  }

  throw new GraphQLError("Moving encounters is currently closed", {
    extensions: {
      code: ErrorCode.DEADLINE_PASSED,
      opensAt: opensAt?.toISOString() ?? null,
      closesAt: closesAt?.toISOString() ?? null,
    },
  });
}
