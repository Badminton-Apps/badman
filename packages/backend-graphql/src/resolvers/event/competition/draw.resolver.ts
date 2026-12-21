import { User } from "@badman/backend-authorization";
import {
  DrawCompetition,
  DrawCompetitionUpdateInput,
  EncounterCompetition,
  EventEntry,
  Game,
  Player,
  RankingSystem,
  Standing,
  SubEventCompetition,
} from "@badman/backend-database";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { promotionFlags, sortStanding } from "@badman/utils";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { Sequelize } from "sequelize-typescript";
import { SubEventCompetitionLoaderService } from "../../../loaders";
import { ListArgs } from "../../../utils";
import { Sync, SyncQueue } from "@badman/backend-queue";
import { InjectQueue } from "@nestjs/bull";
import { Queue } from "bull";

@Resolver(() => DrawCompetition)
export class DrawCompetitionResolver {
  private readonly logger = new Logger(DrawCompetitionResolver.name);

  constructor(
    private _sequelize: Sequelize,
    private _pointService: PointsService,
    @InjectQueue(SyncQueue) private _syncQueue: Queue,
    private readonly rankingSystemService: RankingSystemService,
    private readonly subEventLoader: SubEventCompetitionLoaderService
  ) {}

  @Query(() => DrawCompetition)
  async drawCompetition(@Args("id", { type: () => ID }) id: string): Promise<DrawCompetition> {
    const drawCompetition = await DrawCompetition.findByPk(id);

    if (!drawCompetition) {
      throw new NotFoundException(id);
    }
    return drawCompetition;
  }

  @Query(() => [DrawCompetition])
  async drawCompetitions(@Args() listArgs: ListArgs): Promise<DrawCompetition[]> {
    return DrawCompetition.findAll(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => SubEventCompetition)
  async subEventCompetition(@Parent() draw: DrawCompetition): Promise<SubEventCompetition> {
    return this.subEventLoader.load(draw.subeventId) as Promise<SubEventCompetition>;
  }

  @ResolveField(() => [EventEntry])
  async eventEntries(@Parent() draw: DrawCompetition): Promise<EventEntry[]> {
    return draw.getEventEntries();
  }

  @ResolveField(() => [EncounterCompetition])
  async encounterCompetitions(
    @Parent() draw: DrawCompetition,
    @Args() listArgs: ListArgs
  ): Promise<EncounterCompetition[]> {
    return draw.getEncounterCompetitions(ListArgs.toFindOptions(listArgs));
  }

  @Mutation(() => DrawCompetition)
  async updateDrawCompetition(
    @User() user: Player,
    @Args("data") updateDrawCompetitionData: DrawCompetitionUpdateInput
  ): Promise<DrawCompetition> {
    if (!(await user.hasAnyPermission([`edit:competition`]))) {
      throw new UnauthorizedException(`You do not have permission to update a competition`);
    }

    // if no transaction is passed, create a new one
    const transaction = await this._sequelize.transaction();

    try {
      const drawCompetitionDb = await DrawCompetition.findByPk(updateDrawCompetitionData.id);

      if (!drawCompetitionDb) {
        throw new NotFoundException(`${DrawCompetition.name}: ${updateDrawCompetitionData.id}`);
      }

      // if the draws risers/fallers have changed, recalculate the standings
      if (
        drawCompetitionDb.risers !== updateDrawCompetitionData.risers ||
        drawCompetitionDb.fallers !== updateDrawCompetitionData.fallers
      ) {
        const entries = await drawCompetitionDb.getEventEntries({ transaction });
        const standings: Standing[] = [];
        for (const entry of entries) {
          const standing = await entry.getStanding({ transaction });

          if (!standing) {
            this.logger.warn(`No standing found for entry ${entry.id}`);
          } else {
            standings.push(standing);
          }
        }

        // sort the standings by place
        standings.sort(sortStanding);

        // Promoted or relegated by the new numbers (C320 art. 31; BAD-403).
        // A number left out of the update keeps its stored value.
        const risers = updateDrawCompetitionData.risers ?? drawCompetitionDb.risers;
        const fallers = updateDrawCompetitionData.fallers ?? drawCompetitionDb.fallers;
        standings.forEach((standing, i) => {
          const { riser, faller } = promotionFlags(i + 1, standings.length, risers, fallers);
          standing.riser = riser;
          standing.faller = faller;
        });

        // save the standings
        for (const standing of standings) {
          standing.changed("faller", true);
          standing.changed("riser", true);
          await standing.save({ transaction });
        }
      }

      // Update db. A missing or null number keeps the stored one.
      const result = await drawCompetitionDb.update(
        {
          ...updateDrawCompetitionData,
          risers: updateDrawCompetitionData.risers ?? drawCompetitionDb.risers,
          fallers: updateDrawCompetitionData.fallers ?? drawCompetitionDb.fallers,
        },
        { transaction }
      );

      // Commit transaction
      await transaction.commit();

      return result;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => [DrawCompetition])
  async updateDrawCompetitions(
    @User() user: Player,
    @Args("data", { type: () => [DrawCompetitionUpdateInput] })
    updateDrawCompetitionData: DrawCompetitionUpdateInput[]
  ): Promise<DrawCompetition[]> {
    // update all draw competitions in a transaction
    if (!(await user.hasAnyPermission([`edit:competition`]))) {
      throw new UnauthorizedException(`You do not have permission to update a competition`);
    }

    const results = [];
    for (const data of updateDrawCompetitionData) {
      try {
        const result = await this.updateDrawCompetition(user, data);
        results.push(result);
      } catch (error) {
        this.logger.error(error);
        throw error;
      }
    }

    return results;
  }

  @Mutation(() => Boolean)
  async recalculateDrawCompetitionRankingPoints(
    @User() user: Player,
    @Args("drawId", { type: () => ID }) drawId: string,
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
      const draw = await DrawCompetition.findByPk(drawId, {
        transaction,
      });

      if (!draw) {
        throw new NotFoundException(`${DrawCompetition.name}  not found for ${drawId}`);
      }

      const encounters = await draw.getEncounterCompetitions({
        transaction,
        include: [{ model: Game }],
      });

      const games = encounters.reduce((acc, enc) => {
        acc.push(...(enc.games ?? []));
        return acc;
      }, [] as Game[]);

      for (const game of games ?? []) {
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

  @Mutation(() => Boolean)
  async recalculateStandingDraw(
    @User() user: Player,
    @Args("drawId", { type: () => ID }) drawId: string
  ) {
    if (!(await user.hasAnyPermission(["re-sync:points"]))) {
      throw new UnauthorizedException(`You do not have permission to sync points`);
    }

    const draw = await DrawCompetition.findByPk(drawId, {
      attributes: ["id"],
    });

    if (!draw) {
      throw new NotFoundException(`${DrawCompetition.name}  not found for ${drawId}`);
    }

    await this._syncQueue.add(
      Sync.ScheduleRecalculateStandingCompetitionDraw,
      {
        drawId: draw.id,
      },
      {
        removeOnComplete: true,
        removeOnFail: 1,
      }
    );

    return true;
  }
}
