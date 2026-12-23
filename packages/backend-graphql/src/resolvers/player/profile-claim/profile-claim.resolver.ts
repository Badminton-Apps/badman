import {
  Authenticated,
  Authorize,
  CurrentLogin,
  globalClaim,
  LoggedIn,
  Login,
  Public,
  User,
} from "@badman/backend-authorization";
import { Player, ProfileClaimRequest, ProfileClaimRequestStatus } from "@badman/backend-database";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { clubAdminOfClaimedPlayer } from "./profile-claim.policies";
import { GLOBAL_APPROVER_CLAIM, ProfileClaimService } from "./profile-claim.service";
import { ProfileClaimResult } from "./profile-claim.types";

@Resolver(() => ProfileClaimRequest)
export class ProfileClaimResolver {
  constructor(private readonly profileClaims: ProfileClaimService) {}

  /**
   * Links the caller's login to a player profile, or files a request for an
   * admin when the login's verified email does not match the profile.
   */
  @Authenticated()
  @Mutation(() => ProfileClaimResult)
  async claimAccount(
    @Login() login: CurrentLogin,
    // String, not ID: the argument type the frontend already sends.
    @Args("playerId") playerId: string
  ): Promise<ProfileClaimResult> {
    return this.profileClaims.claim(login, playerId);
  }

  /** The claim requests the caller may decide on. */
  @LoggedIn()
  @Query(() => [ProfileClaimRequest])
  async profileClaimRequests(
    @User() user: Player,
    @Args("status", { type: () => ProfileClaimRequestStatus, nullable: true })
    status?: ProfileClaimRequestStatus
  ): Promise<ProfileClaimRequest[]> {
    return this.profileClaims.requestsFor(user, status ?? undefined);
  }

  @Authorize(globalClaim(GLOBAL_APPROVER_CLAIM), clubAdminOfClaimedPlayer)
  @Mutation(() => ProfileClaimRequest)
  async decideProfileClaimRequest(
    @User() user: Player,
    @Args("id", { type: () => ID }) id: string,
    @Args("approve") approve: boolean
  ): Promise<ProfileClaimRequest> {
    return this.profileClaims.decide(id, approve, user);
  }

  /** The claimed profile; included by `profileClaimRequests`, loaded otherwise. */
  @Public()
  @ResolveField(() => Player, { nullable: true })
  async player(@Parent() request: ProfileClaimRequest): Promise<Player | null> {
    if (request.player) return request.player;
    if (!request.playerId) return null;
    return Player.findByPk(request.playerId, { paranoid: false });
  }
}
