import {
  Player,
  RankingPlace,
  RankingPlaceNewInput,
  RankingPlaceUpdateInput,
  RankingSystem,
  AuditService,
} from "@badman/backend-database";
import { RankingSystemService } from "@badman/backend-ranking";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { Sequelize } from "sequelize-typescript";
import { User } from "@badman/backend-authorization";
import { ListArgs } from "../../utils";
import { getRankingProtected, LoggingAction } from "@badman/utils";

/**
 * Only Badminton Vlaanderen's ranking administrator corrects rankings
 * (Badminton Vlaanderen, BAD-405, S3-V4): the rankings come from the
 * federation's publications, and a correction made there is copied here by
 * hand. That takes `edit:ranking`, not a permission to edit the player.
 */
async function assertCanEditRankings(user: Player) {
  if (!(await user.hasAnyPermission(["edit:ranking"]))) {
    throw new UnauthorizedException(`You do not have permission to edit rankings`);
  }
}

@Resolver(() => RankingPlace)
export class RankingPlaceResolver {
  private readonly logger = new Logger(RankingPlaceResolver.name);

  constructor(
    private _sequelize: Sequelize,
    private readonly rankingSystemService: RankingSystemService
  ) {}

  @Query(() => RankingPlace)
  async rankingPlace(@Args("id", { type: () => ID }) id: string): Promise<RankingPlace> {
    let place = await RankingPlace.findByPk(id);

    if (!place) {
      throw new NotFoundException(id);
    }

    if (!place.single || !place.double || !place.mix) {
      // if one of the levels is not set, get the default from the system
      const system = await this.rankingSystemService.getById(place.systemId);
      if (!system) {
        throw new NotFoundException(`${RankingSystem.name}: ${place.systemId}`);
      }

      place = getRankingProtected(place, system);
    }

    return place;
  }

  @Query(() => [RankingPlace])
  async rankingPlaces(@Args() listArgs: ListArgs): Promise<RankingPlace[]> {
    const places = await RankingPlace.findAll(ListArgs.toFindOptions(listArgs));

    // if one of the levels is not set, get the default from the system
    for (let place of places) {
      if (!place.single || !place.double || !place.mix) {
        const system = await this.rankingSystemService.getById(place.systemId);

        if (!system) {
          throw new NotFoundException(`${RankingSystem.name}: ${place.systemId}`);
        }

        place = getRankingProtected(place, system);
      }
    }

    return places;
  }

  @ResolveField(() => RankingSystem)
  async rankingSystem(@Parent() rankingPlace: RankingPlace): Promise<RankingSystem | null> {
    return this.rankingSystemService.getById(rankingPlace.systemId);
  }

  @ResolveField(() => Player)
  async player(@Parent() rankingPlace: RankingPlace): Promise<Player> {
    return rankingPlace.getPlayer();
  }

  @Mutation(() => RankingPlace)
  async updateRankingPlace(
    @User() user: Player,
    @Args("data")
    updateRankingPlaceData: RankingPlaceUpdateInput
  ) {
    await assertCanEditRankings(user);

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const rankingPlace = await RankingPlace.findByPk(updateRankingPlaceData.id, {
        transaction,
      });

      if (!rankingPlace) {
        throw new NotFoundException(`${RankingPlace.name}: ${updateRankingPlaceData.id}`);
      }

      // Update rankingPlace
      await rankingPlace.update(updateRankingPlaceData, {
        transaction,
      });

      // Commit transaction
      await transaction.commit();

      return rankingPlace;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => RankingPlace)
  async newRankingPlace(
    @User() user: Player,
    @Args("data") newRankingPlaceData: RankingPlaceNewInput
  ) {
    await assertCanEditRankings(user);

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const player = await Player.findByPk(newRankingPlaceData.playerId, {
        transaction,
      });

      if (!player) {
        throw new NotFoundException(`${Player.name}: ${newRankingPlaceData.playerId}`);
      }

      // Update club
      const place = await RankingPlace.create({ ...newRankingPlaceData }, { transaction });

      // Commit transaction
      await transaction.commit();

      return place;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }
  @Mutation(() => Boolean)
  async removeRankingPlace(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    await assertCanEditRankings(user);

    const rankingPlace = await RankingPlace.findByPk(id);

    if (!rankingPlace) {
      throw new NotFoundException(`${RankingPlace.name}: ${id}`);
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      await rankingPlace.destroy({
        transaction,
      });
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "RankingPlace",
          id: rankingPlace.id,
          before: {
            playerId: rankingPlace.playerId,
            systemId: rankingPlace.systemId,
            rankingDate: rankingPlace.rankingDate,
          },
        },
        transaction
      );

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
