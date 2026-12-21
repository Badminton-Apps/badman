import { Policy, PolicyContext } from "@badman/backend-authorization";
import { Comment, CommentNewInput, EncounterCompetition } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";
import { loadOnce } from "../../utils";

type CommentArgs = { data?: Partial<Pick<CommentNewInput, "linkType" | "linkId" | "clubId">> };

/**
 * Who may write a comment, per link type (BAD-468). The comment's club is the
 * side the caller writes for, so the caller needs the right for that club.
 *
 * - `competition` (enrollment remarks): admin of the club, or a global club or
 *   competition admin.
 * - `encounterChange`: `change:encounter` for the club, or `change-any:encounter`.
 * - `encounter`: the same, or the encounter's game leader.
 *
 * That the club is the home or away side is checked when the comment is attached.
 */
export const commentAuthor: Policy<CommentArgs> = {
  name: "commentAuthor",
  async can({ user, args, loaded }) {
    if (!user) return false;
    const { linkType, linkId, clubId } = args.data ?? {};
    const forClub = (permission: string) => (clubId ? [`${clubId}_${permission}`] : []);

    switch (linkType) {
      case "competition":
        return (
          !!clubId &&
          user.hasAnyPermission([...forClub("edit:club"), "edit-any:club", "edit:competition"])
        );
      case "encounterChange":
        return user.hasAnyPermission([...forClub("change:encounter"), "change-any:encounter"]);
      case "encounter": {
        if (await user.hasAnyPermission([...forClub("change:encounter"), "change-any:encounter"])) {
          return true;
        }
        if (!linkId) return false;
        const key = `EncounterCompetition:${linkId}`;
        if (!loaded.has(key)) {
          const encounter = await EncounterCompetition.findByPk(linkId, {
            attributes: ["id", "gameLeaderId"],
          });
          loaded.set(key, encounter ? { gameLeaderId: encounter.gameLeaderId } : null);
        }
        const encounter = loaded.get(key) as { gameLeaderId?: string } | null;
        return !!encounter?.gameLeaderId && encounter.gameLeaderId === user.id;
      }
      default:
        return false;
    }
  },
};

/** The author of the comment in `args.data.id`, for `selfPlayer` (BAD-469). */
export async function authorOfComment(
  args: { data?: { id?: string } },
  context: PolicyContext<unknown>
) {
  const id = args.data?.id;
  if (!id || !IsUUID(id)) return undefined;
  const comment = await loadOnce(context.loaded, `Comment:${id}`, async () => {
    const found = await Comment.findByPk(id, { attributes: ["id", "playerId"] });
    return found ? { playerId: found.playerId } : null;
  });
  return comment?.playerId;
}
