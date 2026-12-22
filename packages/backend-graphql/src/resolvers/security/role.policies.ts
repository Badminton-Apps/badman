import {
  forClub,
  Grant,
  holds,
  loadOnce,
  Permission,
  Policy,
  PolicyContext,
} from "@badman/backend-authorization";
import { Role } from "@badman/backend-database";
import { IsUUID, SecurityType } from "@badman/utils";

type RoleLink = { linkId?: string | null; linkType?: string | null };

/**
 * The permissions that manage a role (BAD-474, behaviour of before the
 * declared policies): `edit-any:club`, or `edit:role` through the role of the
 * club the role is linked to. `alsoClubEditor` adds `edit:club` of that club,
 * which only `updateRolePlayers` accepted. Roles linked to a team, competition
 * or tournament are managed by `edit-any:club` only; their scoped checks never
 * matched a claim. BAD-395 (FR-008) decides the final rule.
 */
export function roleManagerGrants(role: RoleLink | null, alsoClubEditor = false): Grant[] {
  const grants: Grant[] = [Permission.EditAnyClub];
  if (role?.linkType === SecurityType.CLUB && role.linkId) {
    grants.push(forClub(role.linkId, Permission.EditRole));
    if (alsoClubEditor) grants.push(forClub(role.linkId, Permission.EditClub));
  }
  return grants;
}

async function storedRole(id: string | undefined, context: PolicyContext<unknown>) {
  if (!id || !IsUUID(id)) return null;
  return loadOnce(context, `Role:${id}`, async () => {
    const role = await Role.findByPk(id, { attributes: ["id", "linkId", "linkType"] });
    return role ? { linkId: role.linkId, linkType: role.linkType } : null;
  });
}

/** Manages the stored role that `roleOf` names. */
export function roleManager<TArgs>(
  name: string,
  roleOf: (args: TArgs) => string | undefined,
  alsoClubEditor = false
): Policy<TArgs> {
  return {
    name,
    async can(context) {
      if (!context.user) return false;
      const role = await storedRole(roleOf(context.args), context as PolicyContext<unknown>);
      return holds(context.user, ...roleManagerGrants(role, alsoClubEditor));
    },
  };
}

/** Manages a new role for the entity it is linked to (`args.data.linkId` / `linkType`). */
export const newRoleManager: Policy<{ data?: RoleLink }> = {
  name: "newRoleManager",
  async can(context) {
    if (!context.user) return false;
    return holds(context.user, ...roleManagerGrants(context.args.data ?? null));
  },
};

export const roleManagerById = roleManager("roleManager", (args: { id?: string }) => args.id);
export const roleManagerOfData = roleManager(
  "roleManager",
  (args: { data?: { id?: string } }) => args.data?.id
);
export const roleManagerOfRoleId = roleManager(
  "roleManager",
  (args: { roleId?: string }) => args.roleId
);
export const roleMembersEditor = roleManager(
  "roleMembersEditor",
  (args: { roleId?: string }) => args.roleId,
  true
);
