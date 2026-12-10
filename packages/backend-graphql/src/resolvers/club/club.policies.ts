import { PolicyContext } from "@badman/backend-authorization";
import { ClubPlayerMembership } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";
import { loadOnce } from "../../utils";

/**
 * The club of the membership in `args.data.id`, as stored (BAD-469). The
 * permission is checked against the stored club, never against a `clubId` in
 * the input.
 */
export async function clubOfMembership(
  args: { data?: { id?: string } },
  context: PolicyContext<unknown>
) {
  const id = args.data?.id;
  if (!id || !IsUUID(id)) return undefined;
  const membership = await loadOnce(context.loaded, `ClubPlayerMembership:${id}`, async () => {
    const found = await ClubPlayerMembership.findByPk(id, { attributes: ["id", "clubId"] });
    return found ? { clubId: found.clubId } : null;
  });
  return membership?.clubId;
}
