import {
  GlobalPermission,
  holds,
  loadOnce,
  Permission,
  Policy,
} from "@badman/backend-authorization";
import { AdminSetting } from "@badman/backend-database";

/** The permission that edits each admin setting, by its key. */
export const SETTING_PERMISSIONS: Record<string, GlobalPermission[]> = {
  enrollment: [Permission.ChangeEnrollment],
  movingEncounters: [Permission.ChangeAnyEncounter],
};

type UpdateSettingArgs = { data?: { id?: string } };

/**
 * Holds the permission of the setting being updated (`SETTING_PERMISSIONS`).
 * A setting that does not exist, or has no permission configured, refuses.
 */
export const settingEditor: Policy<UpdateSettingArgs> = {
  name: "settingEditor",
  async can(context) {
    const id = context.args.data?.id;
    if (!context.user || !id) return false;
    const setting = await loadOnce(context, `AdminSetting:${id}`, () =>
      AdminSetting.findByPk(id, { attributes: ["id", "key"] })
    );
    const permissions = setting ? SETTING_PERMISSIONS[setting.key] : undefined;
    if (!permissions) return false;
    return holds(context.user, ...permissions);
  },
};
