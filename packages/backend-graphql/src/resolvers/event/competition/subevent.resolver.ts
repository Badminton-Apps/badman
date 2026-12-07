import { User } from "@badman/backend-authorization";
import { CACHE_TTL } from "@badman/backend-cache";
import {
  DrawCompetition,
  EncounterCompetition,
  EventCompetition,
  EventEntry,
  Game,
  Player,
  RankingGroup,
  RankingLastPlace,
  RankingSystem,
  SubEventCompetition,
  SubEventCompetitionAverageLevel,
  SubEventCompetitionUpdateInput,
} from "@badman/backend-database";
import { Sync, SyncQueue } from "@badman/backend-queue";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { InjectQueue } from "@nestjs/bull";
import { CACHE_MANAGER } from "@nestjs/cache-manager";
import { Inject, Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { Queue } from "bull";
import { Cache } from "cache-manager";
import { QueryTypes } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { EventCompetitionLoaderService } from "../../../loaders";
import { ListArgs } from "../../../utils";
import { averageLevels } from "./average-level";

@Resolver(() => SubEventCompetition)
export class SubEventCompetitionResolver {
  private readonly logger = new Logger(SubEventCompetitionResolver.name);

  constructor(
    @Inject(CACHE_MANAGER) private readonly _cacheManager: Cache,
    @InjectQueue(SyncQueue) private _syncQueue: Queue,
    private _sequelize: Sequelize,
    private _pointService: PointsService,
    private readonly rankingSystemService: RankingSystemService,
    private readonly eventCompetitionLoader: EventCompetitionLoaderService
  ) {}

  @Query(() => SubEventCompetition)
  async subEventCompetition(
    @Args("id", { type: () => ID }) id: string
  ): Promise<SubEventCompetition> {
    const subEventCompetition = await SubEventCompetition.findByPk(id);

    if (!subEventCompetition) {
      throw new NotFoundException(id);
    }
    return subEventCompetition;
  }

  @Query(() => [SubEventCompetition])
  async subEventCompetitions(@Args() listArgs: ListArgs): Promise<SubEventCompetition[]> {
    return SubEventCompetition.findAll({
      ...ListArgs.toFindOptions(listArgs),
      include: [{ model: EventCompetition }],
    });
  }

  @ResolveField(() => EventCompetition)
  async eventCompetition(@Parent() subEvent: SubEventCompetition): Promise<EventCompetition> {
    return this.eventCompetitionLoader.load(subEvent.eventId) as Promise<EventCompetition>;
  }

  @ResolveField(() => [DrawCompetition])
  async drawCompetitions(
    @Parent() subEvent: SubEventCompetition,
    @Args() listArgs: ListArgs
  ): Promise<DrawCompetition[]> {
    return subEvent.getDrawCompetitions(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => [RankingGroup])
  async rankingGroups(@Parent() subEvent: SubEventCompetition): Promise<RankingGroup[]> {
    return subEvent.getRankingGroups();
  }

  @ResolveField(() => [EventEntry])
  async eventEntries(@Parent() subEvent: SubEventCompetition): Promise<EventEntry[]> {
    return subEvent.getEventEntries();
  }

  @ResolveField(() => [SubEventCompetitionAverageLevel], {
    complexity: ({ childComplexity }) => childComplexity * 100,
    description: "Get the average level of the players within sub event",
    nullable: true,
  })
  async averageLevel(
    @Parent() subEvent: SubEventCompetition
  ): Promise<SubEventCompetitionAverageLevel[]> {
    const cacheKey = `subevent-competition-average-level-${subEvent.id}`;
    const cached = await this._cacheManager.get<SubEventCompetitionAverageLevel[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const primarySystem = await this.rankingSystemService.getPrimary();
    if (!primarySystem) {
      throw new NotFoundException(`${RankingSystem.name}: primary ranking system not found`);
    }

    // One query counts every player's games in the sub-event, where the old
    // code ran one query per draw, encounter and game (S2 research C4).
    const rows = await this._sequelize.query<{
      playerId: string;
      gender: "M" | "F";
      games: number | string;
    }>(
      `SELECT "p"."id" AS "playerId", "p"."gender", COUNT(*) AS "games"
       FROM event."DrawCompetitions" AS "d"
       JOIN event."EncounterCompetitions" AS "e" ON "e"."drawId" = "d"."id"
       JOIN event."Games" AS "g" ON "g"."linkId" = "e"."id" AND "g"."linkType" = 'competition'
       JOIN event."GamePlayerMemberships" AS "gpm" ON "gpm"."gameId" = "g"."id"
       JOIN public."Players" AS "p" ON "p"."id" = "gpm"."playerId"
       WHERE "d"."subeventId" = :subEventId AND "p"."gender" IN ('M', 'F')
       GROUP BY "p"."id", "p"."gender"`,
      { type: QueryTypes.SELECT, replacements: { subEventId: subEvent.id } }
    );
    // Postgres returns COUNT(*) as a string.
    const players = rows.map((row) => ({ ...row, games: Number(row.games) }));
    this.logger.debug(`Found ${players.length} players`);

    const places =
      players.length === 0
        ? []
        : await RankingLastPlace.findAll({
            attributes: ["playerId", "single", "double", "mix"],
            where: {
              systemId: primarySystem.id,
              playerId: players.map((player) => player.playerId),
            },
          });

    const averages = averageLevels(
      players,
      places.map((place) => ({
        playerId: place.playerId as string,
        single: place.single,
        double: place.double,
        mix: place.mix,
      })),
      subEvent.eventType
    );

    // Cache this for a week
    await this._cacheManager.set(cacheKey, averages, CACHE_TTL);
    return averages;
  }

  @Mutation(() => Boolean)
  async recalculateSubEventCompetitionRankingPoints(
    @User() user: Player,
    @Args("subEventId", { type: () => ID }) subEventId: string,
    @Args("systemId", { type: () => ID, nullable: true }) systemId: string
  ): Promise<boolean> {
    if (!(await user.hasAnyPermission(["re-sync:points"]))) {
      throw new UnauthorizedException(`You do not have permission to sync points`);
    }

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
      const subEvent = await SubEventCompetition.findByPk(subEventId, {
        transaction,
      });

      if (!subEvent) {
        throw new NotFoundException(`${SubEventCompetition.name}  not found for ${subEventId}`);
      }

      const draws = await subEvent.getDrawCompetitions({
        transaction,
        include: [{ model: EncounterCompetition, include: [{ model: Game }] }],
      });

      const games = draws.reduce((acc, draw) => {
        acc.push(
          ...(draw.encounterCompetitions ?? []).reduce(
            (acc, enc) => acc.concat(enc.games ?? []),
            [] as Game[]
          )
        );
        return acc;
      }, [] as Game[]);

      for (const game of games ?? []) {
        await this._pointService.createRankingPointforGame(system, game, {
          transaction,
        });
      }

      this.logger.log(`Recalculated ${games.length} ranking points for draw ${subEventId}`);

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => Boolean)
  async recalculateStandingSubEvent(
    @User() user: Player,
    @Args("subEventId", { type: () => ID }) subEventId: string
  ) {
    if (!(await user.hasAnyPermission(["re-sync:points"]))) {
      throw new UnauthorizedException(`You do not have permission to sync points`);
    }

    const event = await SubEventCompetition.findByPk(subEventId, {
      attributes: ["id"],
    });

    if (!event) {
      throw new NotFoundException(`${SubEventCompetition.name}  not found for ${subEventId}`);
    }

    await this._syncQueue.add(
      Sync.ScheduleRecalculateStandingCompetitionSubEvent,
      {
        eventId: event.id,
      },
      {
        removeOnComplete: true,
        removeOnFail: 1,
      }
    );

    return true;
  }
  @Mutation(() => SubEventCompetition)
  async updateSubEventCompetition(
    @User() user: Player,
    @Args("data") updateData: SubEventCompetitionUpdateInput
  ): Promise<SubEventCompetition> {
    if (!(await user.hasAnyPermission(["edit:competition"]))) {
      throw new UnauthorizedException(`You do not have permission to edit competition`);
    }

    const subEventCompetition = await SubEventCompetition.findByPk(updateData.id);

    if (!subEventCompetition) {
      throw new NotFoundException(`${SubEventCompetition.name}: ${updateData.id}`);
    }

    // Update the sub event competition
    await subEventCompetition.update(updateData);

    return subEventCompetition;
  }
}
