import { Player } from "@badman/backend-database";
import { Field, ID, ObjectType, registerEnumType } from "@nestjs/graphql";

export enum ProfileClaimStatus {
  /** The login is linked to the profile. */
  LINKED = "LINKED",
  /** An admin has to decide; see `requestId`. */
  PENDING = "PENDING",
}

registerEnumType(ProfileClaimStatus, { name: "ProfileClaimStatus" });

/** Result of `claimAccount` (contracts/graphql-changes.md, "Profile claim"). */
@ObjectType("ProfileClaimResult")
export class ProfileClaimResult {
  @Field(() => ProfileClaimStatus)
  status!: ProfileClaimStatus;

  /** The linked profile, when `status` is `LINKED`. */
  @Field(() => Player, { nullable: true })
  player?: Player;

  /** The request an admin decides on, when `status` is `PENDING`. */
  @Field(() => ID, { nullable: true })
  requestId?: string;
}
