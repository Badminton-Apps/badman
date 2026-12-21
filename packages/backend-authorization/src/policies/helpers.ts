import { Team } from "@badman/backend-database";
import { Policy, PolicyContext, ScopeOf } from "./policy";

/**
 * Permission strings come from `Player.getPermissions()`: a claim held directly
 * keeps its name (`edit:faq`); a claim that comes through a role is prefixed
 * with the role's link id (`<clubId>_edit:club`).
 */
function scoped(scopeId: string, permission: string) {
  return `${scopeId}_${permission}`;
}

/** The claim under its bare name, as `getPermissions()` gives a directly held claim. */
export function globalClaim(permission: string): Policy {
  return {
    name: `globalClaim(${permission})`,
    async can({ user }) {
      if (!user) return false;
      return user.hasAnyPermission([permission]);
    },
  };
}

/**
 * The claim through a role linked to the club that `clubOf` returns. The bare
 * claim name does not count: a club role never produces it, so accepting it
 * would let a directly assigned club claim act on every club. Combine with
 * `globalClaim(...)` for the "any club" variant.
 */
export function clubClaim<TArgs>(permission: string, clubOf: ScopeOf<TArgs>): Policy<TArgs> {
  return {
    name: `clubClaim(${permission})`,
    async can(context) {
      if (!context.user) return false;
      const clubId = await clubOf(context.args, context);
      if (!clubId) return false;
      return context.user.hasAnyPermission([scoped(clubId, permission)]);
    },
  };
}

/**
 * A team claim. Team claims sit in club roles, so the permission is prefixed
 * with the team's club. The team is loaded once per request.
 */
export function teamClaim<TArgs>(permission: string, teamOf: ScopeOf<TArgs>): Policy<TArgs> {
  return {
    name: `teamClaim(${permission})`,
    async can(context) {
      if (!context.user) return false;
      const teamId = await teamOf(context.args, context);
      if (!teamId) return false;
      const loaded = await loadTeam(teamId, context);
      if (!loaded?.clubId) return false;
      return context.user.hasAnyPermission([scoped(loaded.clubId, permission)]);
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

async function loadTeam<TArgs>(teamId: string, context: PolicyContext<TArgs>) {
  const key = `Team:${teamId}`;
  if (context.loaded.has(key)) {
    return context.loaded.get(key) as Pick<Team, "id" | "clubId"> | null;
  }
  const found = await Team.findByPk(teamId, { attributes: ["id", "clubId"] });
  const value = found ? { id: found.id, clubId: found.clubId } : null;
  context.loaded.set(key, value);
  return value;
}
