import { EncounterListLoaderService } from "../../../loaders";
import { EncounterChange, EncounterChangeDate, Player } from "@badman/backend-database";
import { NotFoundException } from "@nestjs/common";
import {
  Args,
  Field,
  ID,
  Int,
  Mutation,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";
import { ListArgs } from "../../../utils";
import {
  Authorize,
  clubClaim,
  globalClaim,
  LoggedIn,
  Permission,
  Public,
  User,
} from "@badman/backend-authorization";
import { HallCapacity } from "@badman/backend-change-encounter";
import {
  FinalizeEncounterChangeInput,
  ProposeEncounterChangeDatesInput,
  TriageEncounterChangeInput,
} from "./encounter-change.input";
import {
  FinalizeEncounterChangeResult,
  ProposeEncounterChangeDatesResult,
  TriageEncounterChangeResult,
} from "./encounter-change.result";
import { EncounterChangeService } from "./encounter-change.service";
import { awayClubOfEncounter, homeClubOfEncounter } from "./encounter.policies";

@ObjectType()
export class PagedEncounterChange {
  @Field(() => Int)
  count?: number;

  @Field(() => [EncounterChange])
  rows?: EncounterChange[];
}

@Resolver(() => EncounterChange)
export class EncounterChangeCompetitionResolver {
  constructor(
    private encounterChangeService: EncounterChangeService,
    private readonly encounterLoader: EncounterListLoaderService
  ) {}

  @Public()
  @Query(() => EncounterChange)
  async encounterChange(@Args("id", { type: () => ID }) id: string): Promise<EncounterChange> {
    const encounterChange = await EncounterChange.findByPk(id);
    if (!encounterChange) {
      throw new NotFoundException(id);
    }
    return encounterChange;
  }

  @Public()
  @Query(() => PagedEncounterChange)
  async encounterChanges(
    @Args() listArgs: ListArgs
  ): Promise<{ count: number; rows: EncounterChange[] }> {
    return EncounterChange.findAndCountAll(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => [EncounterChangeDate])
  async dates(@Parent() encounterChange: EncounterChange): Promise<EncounterChangeDate[]> {
    return this.encounterLoader.changeDates(encounterChange.id);
  }

  /**
   * The free places per time slot and date in the halls the encounter can move
   * to (BAD-464). For both clubs of the encounter, like proposing a date, and
   * for Badminton Vlaanderen.
   */
  @Authorize(
    clubClaim(Permission.ChangeEncounter, homeClubOfEncounter),
    clubClaim(Permission.ChangeEncounter, awayClubOfEncounter),
    globalClaim(Permission.ChangeAnyEncounter)
  )
  @Query(() => [HallCapacity])
  async encounterHallCapacity(
    @Args("encounterId", { type: () => ID }) encounterId: string,
    @Args("from", { type: () => Date }) from: Date,
    @Args("to", { type: () => Date }) to: Date
  ): Promise<HallCapacity[]> {
    return this.encounterChangeService.hallCapacity({ encounterId, from, to });
  }

  // Logged in; the service checks change:encounter for the caller's side.
  @LoggedIn()
  @Mutation(() => ProposeEncounterChangeDatesResult)
  async proposeEncounterChangeDates(
    @User() user: Player,
    @Args("input") input: ProposeEncounterChangeDatesInput
  ): Promise<ProposeEncounterChangeDatesResult> {
    return this.encounterChangeService.propose(user, input);
  }

  // Logged in; the service checks change:encounter for the caller's side.
  @LoggedIn()
  @Mutation(() => TriageEncounterChangeResult)
  async triageEncounterChange(
    @User() user: Player,
    @Args("input") input: TriageEncounterChangeInput
  ): Promise<TriageEncounterChangeResult> {
    return this.encounterChangeService.triage(user, input);
  }

  // Logged in; the service checks change:encounter for the caller's side.
  @LoggedIn()
  @Mutation(() => FinalizeEncounterChangeResult)
  async finalizeEncounterChange(
    @User() user: Player,
    @Args("input") input: FinalizeEncounterChangeInput
  ): Promise<FinalizeEncounterChangeResult> {
    return this.encounterChangeService.finalize(user, input);
  }
}
