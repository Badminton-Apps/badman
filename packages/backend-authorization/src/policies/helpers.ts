import { Team } from "@badman/backend-database";
import {
  assertPermission,
  clubPermission,
  ClubScopedPermission,
  GlobalPermission,
  globalPermission,
} from "@badman/utils";
import { Policy, PolicyContext, ScopeOf } from "./policy";

/**
 * Permission strings come from `Player.getPermissions()`: a claim held directly
 * keeps its name (`edit:faq`); a claim that comes through a role is prefixed
 * with the role's link id (`<clubId>_edit:club`). Every helper takes a
 * `Permission` constant from the claim catalog, never a string.
 */

/** The claim under its bare name, as `getPermissions()` gives a directly held claim. */
export function globalClaim(permission: GlobalPermission): Policy {
  assertPermission(permission, ["global"]);
  const required = globalPermission(permission);
  return {
    name: `globalClaim(${permission.name})`,
    async can({ user }) {
      if (!user) return false;
      return user.hasAnyPermission([required]);
    },
  };
}

/**
 * The claim through a role linked to the club that `clubOf` returns. The bare
 * claim name does not count: a club role never produces it, so accepting it
 * would let a directly assigned club claim act on every club. Combine with
 * `globalClaim(...)` for the "any club" variant. Team claims sit in club roles,
 * so they are accepted too.
 */
export function clubClaim<TArgs>(
  permission: ClubScopedPermission,
  clubOf: ScopeOf<TArgs>
): Policy<TArgs> {
  assertPermission(permission, ["club", "team"]);
  return {
    name: `clubClaim(${permission.name})`,
    async can(context) {
      if (!context.user) return false;
      const clubId = await clubOf(context.args, context);
      if (!clubId) return false;
      return context.user.hasAnyPermission([clubPermission(clubId, permission)]);
    },
  };
}

/**
 * A team or club claim checked for a team. Both sit in club roles, so the
 * permission is prefixed with the team's club. The team is loaded once per
 * request.
 */
export function teamClaim<TArgs>(
  permission: ClubScopedPermission,
  teamOf: ScopeOf<TArgs>
): Policy<TArgs> {
  assertPermission(permission, ["club", "team"]);
  return {
    name: `teamClaim(${permission.name})`,
    async can(context) {
      if (!context.user) return false;
      const teamId = await teamOf(context.args, context);
      if (!teamId) return false;
      const loaded = await loadTeam(teamId, context);
      if (!loaded?.clubId) return false;
      return context.user.hasAnyPermission([clubPermission(loaded.clubId, permission)]);
    },
  };
}

/** The caller is the player that `playerOf` returns. */
export function selfPlayer<TArgs>(playerOf: ScopeOf<TArgs>): Policy<TArgs> {
  return {
    name: "selfPlayer",
    async can(context) {
      if (!context.user) return false;
      const playerId = await playerOf(context.args, context);
      return !!playerId && playerId === context.user.id;
    },
  };
}

/** Loads the team's id and club once per operation. */
async function loadTeam<TArgs>(
  teamId: string,
  context: PolicyContext<TArgs>
): Promise<{ id: string; clubId: string | undefined } | null> {
  return loadOnce(context, `Team:${teamId}`, async () => {
    const found = await Team.findByPk(teamId, { attributes: ["id", "clubId"] });
    return found ? { id: found.id, clubId: found.clubId } : null;
  });
}

/**
 * Loads an entity once per operation into the policy context's `loaded`
 * cache, under `key`, so a second policy or the resolver can reuse it. A
 * missing entity is cached as `null`. Use the result for checks only, not for
 * writes inside the resolver's transaction.
 */
export async function loadOnce<T>(
  context: Pick<PolicyContext<unknown>, "loaded">,
  key: string,
  load: () => Promise<T | null>
): Promise<T | null> {
  if (!context.loaded.has(key)) {
    context.loaded.set(key, await load());
  }
  return context.loaded.get(key) as T | null;
}
