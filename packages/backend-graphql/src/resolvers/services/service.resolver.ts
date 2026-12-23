import { Authorize, globalClaim, Permission } from "@badman/backend-authorization";
import { Service } from "@badman/backend-database";
import { Args, Query, Resolver } from "@nestjs/graphql";
import { ListArgs } from "../../utils";

@Resolver(() => Service)
export class ServiceResolver {
  /** Which workers run is operational detail: for the people who manage the background jobs (BAD-486). */
  @Authorize(globalClaim(Permission.ChangeJob))
  @Query(() => [Service])
  async services(@Args() listArgs: ListArgs): Promise<Service[]> {
    return Service.findAll(ListArgs.toFindOptions(listArgs));
  }
}
