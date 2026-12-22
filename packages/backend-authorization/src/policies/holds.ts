import {
  assertPermission,
  clubPermission,
  ClubScopedPermission,
  GlobalPermission,
  globalPermission,
  PermissionClaim,
} from "@badman/utils";
import { Policy, PolicyUser } from "./policy";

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

/** A competition claim, held through the role of one competition. */
export interface CompetitionGrant {
  readonly eventId: string | null | undefined;
  readonly permission: PermissionClaim<"competition">;
}

export type Grant = GlobalPermission | ClubGrant | CompetitionGrant;

/** `permission` through the role of `clubId`. A missing club grants nothing. */
export function forClub(clubId: string | null | undefined, permission: ClubScopedPermission) {
  assertPermission(permission, ["club", "team"]);
  return { clubId, permission } as ClubGrant;
}

/** `permission` through the role of the competition `eventId`. */
export function forCompetition(
  eventId: string | null | undefined,
  permission: PermissionClaim<"competition">
) {
  assertPermission(permission, ["competition"]);
  return { eventId, permission } as CompetitionGrant;
}

/** The permission strings a grant stands for (none when its scope is missing). */
export function permissionStrings(...grants: Grant[]): string[] {
  return grants.flatMap((grant) => {
    if (typeof grant !== "object" || grant === null) {
      assertPermission(grant, ["global"]);
    }
    if ("clubId" in grant) {
      return grant.clubId ? [clubPermission(grant.clubId, grant.permission)] : [];
    }
    if ("eventId" in grant) {
      assertPermission(grant.permission, ["competition"]);
      return grant.eventId ? [`${grant.eventId}_${grant.permission.name}`] : [];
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

/**
 * Evaluates policies the way `PolicyGuard` does, for a decision inside a
 * resolver: passes when one of them passes. Anonymous callers fail.
 */
export async function policyAllows<TArgs>(
  user: PolicyUser | { id?: string; hasAnyPermission?: unknown } | null | undefined,
  policies: Policy<TArgs>[],
  args: TArgs,
  loaded: Map<string, unknown> = new Map()
): Promise<boolean> {
  if (!user?.id || typeof user.hasAnyPermission !== "function") return false;
  const context = { user: user as PolicyUser, args, loaded };
  for (const policy of policies) {
    if (await policy.can(context)) return true;
  }
  return false;
}
