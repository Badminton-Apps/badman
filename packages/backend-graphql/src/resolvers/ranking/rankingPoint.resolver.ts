import { Game, Player, RankingPoint, RankingSystem } from "@badman/backend-database";
import { Logger, NotFoundException } from "@nestjs/common";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { ListArgs } from "../../utils";
import { Authorize, globalClaim, Permission, Public, User } from "@badman/backend-authorization";
import { Sequelize } from "sequelize-typescript";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { PlayerLoaderService } from "../../loaders";

@Resolver(() => RankingPoint)
export class RankingPointResolver {
  protected readonly logger = new Logger(RankingPointResolver.name);

  constructor(
    private _sequelize: Sequelize,
    private pointService: PointsService,
    private readonly rankingSystemService: RankingSystemService,
    private readonly playerLoader: PlayerLoaderService
  ) {}

  @Public()
  @Query(() => RankingPoint)
  async rankingPoint(@Args("id", { type: () => ID }) id: string): Promise<RankingPoint> {
    let rankingPoint = await RankingPoint.findByPk(id);

    if (!rankingPoint) {
      rankingPoint = await RankingPoint.findOne({
        where: {
          slug: id,
        },
      });
    }

    if (!rankingPoint) {
      throw new NotFoundException(id);
    }
    return rankingPoint;
  }

  @Public()
  @Query(() => [RankingPoint])
  async rankingPoints(@Args() listArgs: ListArgs): Promise<RankingPoint[]> {
    return RankingPoint.findAll({
      ...ListArgs.toFindOptions(listArgs),
      // Points of the games of a removed event stop counting (BAD-506): the required join on
      // the paranoid Game model leaves them out.
      include: [{ model: Game, attributes: [], required: true }],
    });
  }

  @Public()
  @ResolveField(() => Player, { nullable: true })
  async player(@Parent() rankingPoint: RankingPoint): Promise<Player | null> {
    return this.playerLoader.load(rankingPoint.playerId);
  }

  @Public()
  @ResolveField(() => RankingSystem)
  async system(@Parent() rankingPoint: RankingPoint): Promise<RankingSystem> {
    const system = await this.rankingSystemService.getById(rankingPoint.systemId);
    if (!system) {
      throw new NotFoundException(`${RankingSystem.name}: ${rankingPoint.systemId}`);
    }
    return system;
  }

  @Authorize(globalClaim(Permission.ResyncPoints))
  @Mutation(() => Boolean)
  async recalculateRankingPoints(
    @User() user: Player,
    @Args("gameId", { type: () => [ID] }) gameId: string[],
    @Args("systemId", { type: () => ID, nullable: true }) systemId: string
  ): Promise<boolean> {
    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const system = systemId
        ? await this.rankingSystemService.getById(systemId)
        : await this.rankingSystemService.getPrimary();

      if (!system) {
        throw new NotFoundException(`No ranking system found for ${systemId || "primary"}`);
      }

      // find all games
      const games = await Game.findAll({
        where: {
          id: gameId,
        },
      });

      for (const game of games) {
        await this.pointService.createRankingPointforGame(system, game, {
          transaction,
        });
      }

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }
}
