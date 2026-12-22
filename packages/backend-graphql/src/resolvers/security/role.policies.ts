import {
  forLink,
  Grant,
  holds,
  loadOnce,
  Permission,
  PermissionClaim,
  Policy,
  PolicyContext,
} from "@badman/backend-authorization";
import { Club, EventCompetition, EventTournament, Role, Team } from "@badman/backend-database";
import { IsUUID, SecurityType } from "@badman/utils";

type RoleLink = { linkId?: string | null; linkType?: string | null };

/** The entity a role's `linkId` points to, per link type. Global roles have no link. */
export const ROLE_LINK_TARGETS: Partial<
  Record<SecurityType, { findByPk(id: string, options: object): Promise<unknown> }>
> = {
  [SecurityType.CLUB]: Club,
  [SecurityType.TEAM]: Team,
  [SecurityType.COMPETITION]: EventCompetition,
  [SecurityType.TOURNAMENT]: EventTournament,
};

/** `edit:<linkType>`, for the link types the claim catalog has an edit claim for. */
const EDIT_LINK: Partial<Record<string, PermissionClaim>> = {
  [SecurityType.CLUB]: Permission.EditClub,
  [SecurityType.TEAM]: Permission.EditTeam,
  [SecurityType.COMPETITION]: Permission.EditCompetition,
};

/**
 * The permissions that manage a role: `edit-any:club`, or `edit:role` held
 * through the role of the entity the role is linked to (club, team,
 * competition or tournament). `alsoLinkEditor` adds `edit:<linkType>` of that
 * entity, which only `updateRolePlayers` and reading the members accept.
 * BAD-395 (FR-008) decides the final rule.
 */
export function roleManagerGrants(role: RoleLink | null, alsoLinkEditor = false): Grant[] {
  const grants: Grant[] = [Permission.EditAnyClub];
  if (role?.linkId) {
    grants.push(forLink(role.linkId, Permission.EditRole));
    const editLink = alsoLinkEditor && role.linkType ? EDIT_LINK[role.linkType] : undefined;
    if (editLink) grants.push(forLink(role.linkId, editLink));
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
  alsoLinkEditor = false
): Policy<TArgs> {
  return {
    name,
    async can(context) {
      if (!context.user) return false;
      const role = await storedRole(roleOf(context.args), context as PolicyContext<unknown>);
      return holds(context.user, ...roleManagerGrants(role, alsoLinkEditor));
    },
  };
}

/**
 * The link of a new role, when `linkId` names an existing entity of
 * `linkType`. Otherwise `null`: a role linked to a club id as a team, or to
 * an id that does not exist, is managed by `edit-any:club` only.
 */
async function existingLink(data: RoleLink | undefined): Promise<RoleLink | null> {
  const target = data?.linkType ? ROLE_LINK_TARGETS[data.linkType as SecurityType] : undefined;
  if (!target || !data?.linkId || !IsUUID(data.linkId)) return null;
  const found = await target.findByPk(data.linkId, { attributes: ["id"] });
  return found ? data : null;
}

/** Manages a new role for the entity it is linked to (`args.data.linkId` / `linkType`). */
export const newRoleManager: Policy<{ data?: RoleLink }> = {
  name: "newRoleManager",
  async can(context) {
    if (!context.user) return false;
    const link = await existingLink(context.args.data);
    return holds(context.user, ...roleManagerGrants(link));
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
