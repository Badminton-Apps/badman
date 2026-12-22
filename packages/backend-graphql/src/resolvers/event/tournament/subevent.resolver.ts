import {
  DrawTournament,
  EventTournament,
  Game,
  Player,
  RankingGroup,
  RankingSystem,
  SubEventTournament,
} from "@badman/backend-database";
import { Logger, NotFoundException } from "@nestjs/common";
import {
  Args,
  Field,
  ID,
  InputType,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";
import { ListArgs, badUserInput } from "../../../utils";
import { Authorize, globalClaim, Permission, Public, User } from "@badman/backend-authorization";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { Sequelize } from "sequelize-typescript";
import { SyncQueue, Sync, jobOptions } from "@badman/backend-queue";
import { InjectQueue } from "@nestjs/bull";
import { Queue } from "bull";
import { SyncDrawOptions } from "./draw.resolver";

@InputType()
export class SyncSubEventOptions extends SyncDrawOptions {
  @Field(() => Boolean, {
    nullable: true,
    description: "Deletes the exsiting sub-event (and childs) and re-creates with the same id",
  })
  deleteSubEvent?: boolean;

  @Field(() => Boolean, { nullable: true })
  updateDraws?: boolean;
}

@Resolver(() => SubEventTournament)
export class SubEventTournamentResolver {
  private readonly logger = new Logger(SubEventTournamentResolver.name);

  constructor(
    private readonly _sequelize: Sequelize,
    private readonly _pointService: PointsService,
    @InjectQueue(SyncQueue) private readonly _syncQueue: Queue,
    private readonly rankingSystemService: RankingSystemService
  ) {}

  @Public()
  @Query(() => SubEventTournament)
  async subEventTournament(
    @Args("id", { type: () => ID }) id: string
  ): Promise<SubEventTournament> {
    const subEventTournament = await SubEventTournament.findByPk(id);

    if (!subEventTournament) {
      throw new NotFoundException(id);
    }
    return subEventTournament;
  }

  @Public()
  @Query(() => [SubEventTournament])
  async subEventTournaments(@Args() listArgs: ListArgs): Promise<SubEventTournament[]> {
    return SubEventTournament.findAll(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => [DrawTournament])
  async drawTournaments(
    @Parent() subEvent: SubEventTournament,
    @Args() listArgs: ListArgs
  ): Promise<DrawTournament[]> {
    return subEvent.getDrawTournaments(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => EventTournament)
  async eventTournament(@Parent() subEvent: SubEventTournament): Promise<EventTournament> {
    return subEvent.getEvent({ paranoid: false });
  }

  @Public()
  @ResolveField(() => [RankingGroup])
  async rankingGroups(@Parent() subEvent: SubEventTournament): Promise<RankingGroup[]> {
    return subEvent.getRankingGroups();
  }

  @Authorize(globalClaim(Permission.ResyncPoints))
  @Mutation(() => Boolean)
  async recalculateSubEventTournamentwRankingPoints(
    @User() user: Player,
    @Args("drawId", { type: () => ID }) drawId: string,
    @Args("systemId", { type: () => ID, nullable: true }) systemId: string
  ): Promise<boolean> {
    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const system = systemId
        ? await this.rankingSystemService.getById(systemId)
        : await this.rankingSystemService.getPrimary();

      if (!system) {
        throw new NotFoundException(`${RankingSystem.name} not found for ${systemId || "primary"}`);
      }

      // find all games
      const subEvent = await SubEventTournament.findByPk(drawId, {
        transaction,
      });

      if (!subEvent) {
        throw new NotFoundException(`${SubEventTournament.name}  not found for ${drawId}`);
      }

      const draws = await subEvent.getDrawTournaments({
        transaction,
        include: [{ model: Game }],
      });

      const games = draws.reduce((acc, draw) => {
        acc.push(...(draw.games ?? []));
        return acc;
      }, [] as Game[]);

      for (const game of games) {
        await this._pointService.createRankingPointforGame(system, game, {
          transaction,
        });
      }

      this.logger.log(`Recalculated ${games.length} ranking points for draw ${drawId}`);

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Authorize(globalClaim(Permission.SyncTournament))
  @Mutation(() => Boolean, {
    description: `
    Sync a subEvent from the tournament\n
\n
    Codes are the visual reality code's\n
\n
    Valid combinations: \n
    - subeventId\n
    - eventId and subEventCode\n
    - eventCode and subEventCode\n

    `,
  })
  async syncSubEvent(
    @User() user: Player,
    @Args("eventId", { type: () => ID, nullable: true }) eventId: string,
    @Args("eventCode", { type: () => ID, nullable: true }) eventCode: string,

    @Args("subEventId", { type: () => ID, nullable: true }) subEventId: string,
    @Args("subEventCode", { type: () => ID, nullable: true }) subEventCode: string,

    @Args("options", { nullable: true }) options: SyncSubEventOptions
  ): Promise<boolean> {
    // Any of the following combinations are valid
    if (!subEventId && !(eventId && subEventCode) && !(eventCode && subEventCode)) {
      throw badUserInput("Invalid arguments");
    }

    await this._syncQueue.add(
      Sync.ScheduleSyncTournamentSubEvent,
      {
        subEventId,
        subEventCode,

        options,
      },
      jobOptions(Sync.ScheduleSyncTournamentSubEvent)
    );

    return true;
  }
}
