import { Authorize, globalClaim, Permission, Public } from "@badman/backend-authorization";
import { Club, ClubPlayerMembership, Player } from "@badman/backend-database";
import { Logger } from "@nestjs/common";
import {
  Args,
  Field,
  Int,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";
import { ListArgs } from "../../utils";

@ObjectType()
export class PagedClubPlayerMembership {
  @Field(() => Int)
  count?: number;

  @Field(() => [ClubPlayerMembership])
  rows?: ClubPlayerMembership[];
}

@Resolver(() => ClubPlayerMembership)
export class ClubPlayerMembershipsResolver {
  private readonly logger = new Logger(ClubPlayerMembershipsResolver.name);

  @Authorize(globalClaim(Permission.ChangeTransfer))
  @Query(() => PagedClubPlayerMembership)
  async clubPlayerMemberships(
    @Args() listArgs: ListArgs
  ): Promise<{ count: number; rows: ClubPlayerMembership[] }> {
    return ClubPlayerMembership.findAndCountAll(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => Club)
  async club(@Parent() membership: ClubPlayerMembership): Promise<Club> {
    return membership.getClub({ paranoid: false });
  }

  @Public()
  @ResolveField(() => Player)
  async player(@Parent() membership: ClubPlayerMembership): Promise<Player> {
    return membership.getPlayer({ paranoid: false });
  }
}
