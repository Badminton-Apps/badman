import { loadOnce, PolicyContext } from "@badman/backend-authorization";
import { ClubPlayerMembership } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";

/**
 * The club of the membership in `args.data.id`, as stored (BAD-469). The
 * permission is checked against the stored club, never against a `clubId` in
 * the input.
 */
export async function clubOfMembership(
  args: { data?: { id?: string } },
  context: PolicyContext<unknown>
) {
  return storedClubOfMembership(args.data?.id, context);
}

/** The club of the membership in `args.id`, as stored. */
export async function clubOfMembershipId(args: { id?: string }, context: PolicyContext<unknown>) {
  return storedClubOfMembership(args.id, context);
}

/** The club a player is added to: `args.data.clubId`. */
export function clubInData(args: { data?: { clubId?: string } }) {
  return args.data?.clubId;
}

/** The club being updated: `args.data.id`. */
export function updatedClub(args: { data?: { id?: string } }) {
  return args.data?.id;
}

async function storedClubOfMembership(id: string | undefined, context: PolicyContext<unknown>) {
  if (!id || !IsUUID(id)) return undefined;
  const membership = await loadOnce(context, `ClubPlayerMembership:${id}`, async () => {
    const found = await ClubPlayerMembership.findByPk(id, { attributes: ["id", "clubId"] });
    return found ? { clubId: found.clubId } : null;
  });
  return membership?.clubId;
}
