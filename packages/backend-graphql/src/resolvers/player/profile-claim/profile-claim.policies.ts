import { forClub, holds, Policy } from "@badman/backend-authorization";
import { ProfileClaimRequest } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";
import { activeClubIdsOf } from "../../../utils";
import { CLUB_APPROVER_CLAIM } from "./profile-claim.service";

type DecideArgs = { id?: string };

/**
 * An admin of a club where the request's player has a confirmed membership
 * that runs today (research R5). Combine with `globalClaim(GLOBAL_APPROVER_CLAIM)`.
 */
export const clubAdminOfClaimedPlayer: Policy<DecideArgs> = {
  name: "clubAdminOfClaimedPlayer",
  async can({ user, args, loaded }) {
    if (!user || !args.id || !IsUUID(args.id)) return false;
    const key = `ProfileClaimRequest:${args.id}`;
    if (!loaded.has(key)) {
      const request = await ProfileClaimRequest.findByPk(args.id, {
        attributes: ["id", "playerId"],
      });
      loaded.set(key, request ? { playerId: request.playerId } : null);
    }
    const playerId = (loaded.get(key) as { playerId?: string | null } | null)?.playerId;
    if (!playerId) return false;

    const clubIds = await activeClubIdsOf(playerId);
    if (clubIds.length === 0) return false;
    return holds(user, ...clubIds.map((clubId) => forClub(clubId, CLUB_APPROVER_CLAIM)));
  },
};
