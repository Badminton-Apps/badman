// @nestjs/common loads reflect-metadata (the Reflect metadata API used below);
// this package does not depend on reflect-metadata itself.
import "@nestjs/common";
import { Policy } from "../policies";

export const POLICY_META_KEY = "badman:policy";

/**
 * Who may call an operation (see specs/041-s4-authorization-hygiene/contracts/authorization.md):
 * - `public`: anyone, including anonymous callers;
 * - `authenticated`: any caller with a valid login, linked to a player or not;
 * - `loggedIn`: any caller linked to a player;
 * - `authorize`: a linked player for whom at least one policy passes.
 */
export type PolicyMeta =
  | { kind: "public" }
  | { kind: "authenticated" }
  | { kind: "loggedIn" }
  // `Policy<never>` accepts a policy for any argument shape; the guard passes the real args.
  | { kind: "authorize"; policies: Policy<never>[] };

function mark(meta: PolicyMeta) {
  return (target: object, propertyKey?: string | symbol, descriptor?: PropertyDescriptor) => {
    const holder = descriptor?.value ?? target;
    if (Reflect.hasOwnMetadata(POLICY_META_KEY, holder)) {
      const name = propertyKey ? String(propertyKey) : (target as { name?: string }).name;
      throw new Error(`${name} already has an authorization marker`);
    }
    Reflect.defineMetadata(POLICY_META_KEY, meta, holder);
  };
}

/** Anyone may call this, including anonymous callers. */
export const Public = () => mark({ kind: "public" });

/**
 * Any caller with a valid login may call this, also when the login is not
 * linked to a player yet. Only for operations that link a login to a player
 * (the profile claim).
 */
export const Authenticated = () => mark({ kind: "authenticated" });

/** Any caller linked to a player may call this. */
export const LoggedIn = () => mark({ kind: "loggedIn" });

/** A linked player may call this when at least one of the policies passes. */
export function Authorize(...policies: Policy<never>[]) {
  if (policies.length === 0) {
    throw new Error("@Authorize needs at least one policy");
  }
  return mark({ kind: "authorize", policies });
}
