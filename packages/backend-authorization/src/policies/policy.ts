/**
 * The part of a player a policy needs. The guard passes the linked `Player`;
 * tests pass a fake.
 */
export interface PolicyUser {
  id: string;
  hasAnyPermission(permissions: string[]): Promise<boolean>;
}

/**
 * What a policy gets to decide on.
 *
 * - `user` is the linked player, or undefined for anonymous callers and logins
 *   without a player.
 * - `args` are the GraphQL arguments, or `{ params, query, body }` for REST.
 * - `loaded` caches entities that scope loaders read, per request, so a
 *   resolver or a second policy can reuse them instead of loading them again.
 */
export interface PolicyContext<TArgs = unknown> {
  user?: PolicyUser;
  args: TArgs;
  loaded: Map<string, unknown>;
}

/**
 * One way to be allowed. `@Authorize(a, b)` passes when any of its policies
 * passes. `can` is declared as a method so a policy for specific arguments can
 * be passed where a general one is expected.
 */
export interface Policy<TArgs = unknown> {
  readonly name: string;
  can(context: PolicyContext<TArgs>): Promise<boolean>;
}

/** Returns the id of the entity a scoped claim applies to. */
export type ScopeOf<TArgs> = (
  args: TArgs,
  context: PolicyContext<TArgs>
) => string | null | undefined | Promise<string | null | undefined>;
