import { Player } from "@badman/backend-database";
import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import { getRequest } from "../utils";

/**
 * The caller without a player: no token, or a login that is not linked to a
 * player. Fails every permission check in every environment (BAD-471);
 * developers get rights locally through the admin seeder, not a bypass.
 */
export class AnonymousUser {
  readonly id = undefined;

  async hasAnyPermission(_required: string[]): Promise<false> {
    return false;
  }

  async hasAllPermission(_required: string[]): Promise<false> {
    return false;
  }

  toJSON() {
    return {};
  }
}

/** The player `PermGuard` put on the request, or an `AnonymousUser`. */
export function currentUserOf(request: { user?: unknown }): Player | AnonymousUser {
  const user = request?.user as Partial<Player> | undefined;
  return user?.id ? (user as Player) : new AnonymousUser();
}

/**
 * Injects the caller. Typed as `Player` in the existing resolvers; without a
 * player it is an `AnonymousUser`, so check `user.id` before using Player-only
 * members.
 */
export const User = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  currentUserOf(getRequest(context))
);
