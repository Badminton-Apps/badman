import { Claim, Player } from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { Args, Field, ID, InputType, Mutation, Query, Resolver } from "@nestjs/graphql";
import { Transaction } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { User } from "@badman/backend-authorization";
import { AuditService } from "@badman/backend-database";
import { ListArgs } from "../../utils";

@InputType()
class ClaimInput {
  @Field(() => ID)
  claimId!: string;

  @Field(() => ID)
  playerId!: string;

  @Field()
  active!: boolean;
}

@Resolver(() => Claim)
export class ClaimResolver {
  private readonly logger = new Logger(ClaimResolver.name);
  constructor(private _sequelize: Sequelize) {}

  @Query(() => Claim)
  async claim(@Args("id", { type: () => ID }) id: string): Promise<Claim> {
    const claim = await Claim.findByPk(id);

    if (!claim) {
      throw new NotFoundException(id);
    }
    return claim;
  }

  @Query(() => [Claim])
  async claims(@Args() listArgs: ListArgs): Promise<Claim[]> {
    return Claim.findAll(ListArgs.toFindOptions(listArgs));
  }

  @Mutation(() => Boolean)
  async assignClaim(
    @User() user: Player,
    @Args("claimId", { type: () => ID }) claimId: string,
    @Args("playerId", { type: () => ID }) playerId: string,
    @Args("active") active: boolean
  ): Promise<boolean> {
    if (!(await user.hasAnyPermission([`edit:claims`]))) {
      throw new UnauthorizedException(`You do not have permission to edit claims`);
    }

    const transaction = await this._sequelize.transaction();
    try {
      const player = await Player.findByPk(playerId, {
        transaction,
      });

      if (!player) {
        throw new NotFoundException(`${Player.name}: ${playerId}`);
      }

      await this.setClaim(user, player, claimId, active, transaction);

      await transaction.commit();
      this.logger.warn(
        `[permission-change] actor=${user.id} action=${active ? "grant" : "revoke"} target=${playerId} claim=${claimId}`
      );
      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => Boolean)
  async assignClaims(
    @User() user: Player,
    @Args("claims", { type: () => [ClaimInput] }) claims: ClaimInput[]
  ): Promise<boolean> {
    if (!(await user.hasAnyPermission(["edit:claims"]))) {
      throw new UnauthorizedException(`You do not have permission to edit claims`);
    }

    const transaction = await this._sequelize.transaction();
    try {
      for (const { playerId, claimId, active } of claims) {
        const player = await Player.findByPk(playerId, { transaction });

        if (!player) {
          throw new NotFoundException(`Player not found: ${playerId}`);
        }

        await this.setClaim(user, player, claimId, active, transaction);

        this.logger.warn(
          `[permission-change] actor=${user.id} action=${active ? "grant" : "revoke"} target=${playerId} claim=${claimId}`
        );
      }

      await transaction.commit();
      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  /** Grants or revokes one claim and records it in the same transaction (BAD-473). */
  private async setClaim(
    user: Player,
    player: Player,
    claimId: string,
    active: boolean,
    transaction: Transaction
  ) {
    const had = await player.hasClaim(claimId, { transaction });
    if (active) {
      await player.addClaim(claimId, { transaction });
    } else {
      await player.removeClaim(claimId, { transaction });
    }
    await AuditService.record(
      {
        action: LoggingAction.ClaimChanged,
        actorId: user.id,
        entity: "Player",
        id: player.id,
        before: { claimId, active: had },
        after: { claimId, active },
      },
      transaction
    );
  }

  // @Mutation(returns => Claim)
  // async addClaim(
  //   @Args('newClaimData') newClaimData: NewClaimInput,
  // ): Promise<Claim> {
  //   const recipe = await this.recipesService.create(newClaimData);
  //   return recipe;
  // }

  // @Mutation(returns => Boolean)
  // async removeClaim(@Args('id') id: string) {
  //   return this.recipesService.remove(id);
  // }
}
