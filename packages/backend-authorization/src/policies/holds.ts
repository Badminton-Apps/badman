import {
  assertPermission,
  clubPermission,
  ClubScopedPermission,
  GlobalPermission,
  globalPermission,
} from "@badman/utils";

/**
 * Permission checks inside a resolver or service, for decisions a marker
 * cannot make: what a caller sees, which branch a mutation takes, or a field
 * that only some callers may change. Who may call an operation at all is
 * declared with `@Authorize` (contracts/authorization.md). These helpers take
 * catalog constants only, like the policies.
 */

/** A caller that may hold permissions: a player, an `AnonymousUser`, or nothing. */
export type PermissionHolder =
  | { hasAnyPermission?: (permissions: string[]) => Promise<boolean> }
  | null
  | undefined;

/** A club or team claim, held through the role of one club. */
export interface ClubGrant {
  readonly clubId: string | null | undefined;
  readonly permission: ClubScopedPermission;
}

export type Grant = GlobalPermission | ClubGrant;

/** `permission` through the role of `clubId`. A missing club grants nothing. */
export function forClub(clubId: string | null | undefined, permission: ClubScopedPermission) {
  assertPermission(permission, ["club", "team"]);
  return { clubId, permission } as ClubGrant;
}

/** The permission strings a grant stands for (none when its scope is missing). */
function permissionStrings(...grants: Grant[]): string[] {
  return grants.flatMap((grant) => {
    if (typeof grant !== "object" || grant === null) {
      assertPermission(grant, ["global"]);
    }
    if ("clubId" in grant) {
      return grant.clubId ? [clubPermission(grant.clubId, grant.permission)] : [];
    }
    return [globalPermission(grant)];
  });
}

/** Whether the caller holds at least one of the grants. Anonymous callers hold none. */
export async function holds(user: PermissionHolder, ...grants: Grant[]): Promise<boolean> {
  if (!user || typeof user.hasAnyPermission !== "function") return false;
  const required = permissionStrings(...grants);
  if (required.length === 0) return false;
  return user.hasAnyPermission(required);
}
