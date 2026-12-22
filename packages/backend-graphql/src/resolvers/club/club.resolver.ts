import { Authorize, clubClaim, globalClaim, User, Permission } from "@badman/backend-authorization";
import {
  Club,
  ClubNewInput,
  ClubPlayerMembership,
  ClubPlayerMembershipNewInput,
  ClubPlayerMembershipUpdateInput,
  ClubUpdateInput,
  ClubWithPlayerMembershipType,
  Comment,
  Location,
  Player,
  PlayerWithClubMembershipType,
  Role,
  Team,
} from "@badman/backend-database";
import { IsUUID, LoggingAction } from "@badman/utils";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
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
import { GraphQLError } from "graphql";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { ListArgs, assertUUID, hasHistoryError, isHistoryRefusal } from "../../utils";
import { ErrorCode } from "../../utils/error-codes";
import { AddPlayerToClubResult } from "./add-player-to-club-result.object";
import { ClubMembershipFilterInput } from "./club-membership-filter.input";
import { ClubMembershipService } from "./club-membership.service";
import { clubOfMembership } from "./club.policies";
import { AuditService } from "@badman/backend-database";

@ObjectType()
export class PagedClub {
  @Field(() => Int)
  count?: number;

  @Field(() => [Club])
  rows?: Club[];
}

@Resolver(() => Club)
export class ClubsResolver {
  private readonly logger = new Logger(ClubsResolver.name);

  constructor(
    private _sequelize: Sequelize,
    private clubMembershipService: ClubMembershipService
  ) {}

  @Query(() => Club)
  async club(@Args("id", { type: () => ID }) id: string): Promise<Club> {
    // get club
    const club = IsUUID(id)
      ? await Club.findByPk(id)
      : await Club.findOne({
          where: {
            slug: id,
          },
        });

    if (!club) {
      throw new NotFoundException(id);
    }
    return club;
  }

  @Query(() => PagedClub)
  async clubs(@Args() listArgs: ListArgs): Promise<{ count: number; rows: Club[] }> {
    return Club.findAndCountAll(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => [Team])
  async teams(@Parent() club: Club, @Args() listArgs: ListArgs): Promise<Team[]> {
    return club.getTeams(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => [Location])
  async locations(@Parent() club: Club, @Args() listArgs: ListArgs): Promise<Location[]> {
    return club.getLocations(ListArgs.toFindOptions(listArgs, Location));
  }

  @ResolveField(() => [Comment])
  async comments(@Parent() club: Club, @Args() listArgs: ListArgs): Promise<Comment[]> {
    return club.getComments(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => [Role])
  async roles(@Parent() club: Club, @Args() listArgs: ListArgs): Promise<Role[]> {
    return club.getRoles(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => [PlayerWithClubMembershipType])
  async players(
    @Parent() club: Club,
    @Args() listArgs: ListArgs,
    @Args("active", { type: () => Boolean, nullable: true, defaultValue: true }) active = true,
    @Args("clubMembership", { type: () => ClubMembershipFilterInput, nullable: true })
    clubMembership?: ClubMembershipFilterInput
  ): Promise<(Player & { ClubMembership: ClubPlayerMembership })[] | Player[] | undefined> {
    const options = ListArgs.toFindOptions(listArgs);

    const optingIn = clubMembership !== undefined && clubMembership !== null;

    if (optingIn) {
      if (clubMembership.id !== undefined && clubMembership.id.length === 0) {
        return [];
      }

      const membershipWhere: Record<string, unknown> = {};
      if (clubMembership.id?.length) {
        membershipWhere["id"] = { [Op.in]: clubMembership.id };
      }
      if (clubMembership.membershipType?.length) {
        membershipWhere["membershipType"] = { [Op.in]: clubMembership.membershipType };
      }
      if (clubMembership.startBefore !== undefined) {
        membershipWhere["start"] = { [Op.lte]: clubMembership.startBefore };
      }
      if (clubMembership.endAfter !== undefined) {
        membershipWhere["end"] = { [Op.gte]: clubMembership.endAfter };
      }
      if (clubMembership.confirmed !== undefined) {
        membershipWhere["confirmed"] = clubMembership.confirmed;
      }

      const anyFieldSet = Object.keys(membershipWhere).length > 0;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const existingIncludes: any[] = Array.isArray(options.include) ? options.include : [];
      options.include = [
        ...existingIncludes,
        {
          model: ClubPlayerMembership,
          as: "ClubPlayerMembership",
          required: anyFieldSet,
          where: anyFieldSet ? membershipWhere : undefined,
        },
      ];
    }

    if (active && !optingIn) {
      /*
      see: ClubPlayerMembership.active
      // but this prevents fetching it from the database to speed up the query
     active =  (
      this.confirmed &&
      this.start &&
      this.start < new Date() &&
      (!this.end || this.end > new Date())
    );
    */

      options.where = {
        ...options.where,

        //TODO - uncomment this
        // [`$${ClubPlayerMembership.name}.start$`]: {
        //   [Op.lt]: new Date(),
        // },
        // [Op.or]: [
        //   {
        //     [`$${ClubPlayerMembership.name}.end$`]: {
        //       [Op.gt]: new Date(),
        //     },
        //   },
        //   {
        //     [`$${ClubPlayerMembership.name}.end$`]: {
        //       [Op.is]: null,
        //     },
        //   },
        // ],
        [`$${ClubPlayerMembership.name}.confirmed$`]: true,
      };
    }

    const players = (await club.getPlayers(options)) as (Player & {
      ClubMembership: ClubPlayerMembership;
    })[];

    // if (active) {
    //   players = players.filter((player) => player.ClubMembership.active);
    // }

    const distinctPlayers = players.filter(
      (player, index, self) => index === self.findIndex((p) => p.id === player.id)
    );
    return distinctPlayers;
  }

  @Mutation(() => Club)
  async createClub(@User() user: Player, @Args("data") newClubData: ClubNewInput) {
    if (!(await user.hasAnyPermission(["add:club"]))) {
      throw new UnauthorizedException(`You do not have permission to add a club`);
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      if (!newClubData.name) {
        throw new Error("Club name is required");
      }

      const clubDb = await Club.create(
        { ...newClubData, name: newClubData.name as string },
        { transaction }
      );

      // Commit transaction
      await transaction.commit();

      return clubDb;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => Club)
  async removeClub(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    const userId = user?.id ?? null;
    try {
      assertUUID(id, "id", { userId });
    } catch (e) {
      this.logger.warn({ code: ErrorCode.BAD_USER_INPUT, field: "id", value: id, userId });
      throw e;
    }

    if (!(await user.hasAnyPermission(["remove:club"]))) {
      throw new UnauthorizedException(`You do not have permission to add a club`);
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const clubDb = await Club.findByPk(id, { transaction });

      if (!clubDb) {
        throw new NotFoundException(`${Club.name}: ${id}`);
      }

      await clubDb.destroy({ transaction });
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Club",
          id: clubDb.id,
          before: { name: clubDb.name, clubId: clubDb.clubId },
        },
        transaction
      );

      // Commit transaction
      await transaction.commit();

      return clubDb;
    } catch (error) {
      await transaction.rollback();
      if (isHistoryRefusal(error)) {
        // Expected: a club with teams cannot be deleted (BAD-472).
        this.logger.warn({ code: ErrorCode.HAS_HISTORY, clubId: id, userId });
        throw hasHistoryError({ entity: "Club", id });
      }
      this.logger.error(error);
      throw error;
    }
  }

  @Mutation(() => Club)
  async updateClub(@User() user: Player, @Args("data") updateClubData: ClubUpdateInput) {
    const userId = user?.id ?? null;
    const clubIdArg = updateClubData.id ?? "";
    try {
      assertUUID(clubIdArg, "id", { userId });
    } catch (e) {
      this.logger.warn({ code: ErrorCode.BAD_USER_INPUT, field: "id", value: clubIdArg, userId });
      throw e;
    }

    if (!(await user.hasAnyPermission([`${updateClubData.id}_edit:club`, "edit-any:club"]))) {
      throw new UnauthorizedException(`You do not have permission to edit this club`);
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const clubDb = await Club.findByPk(updateClubData.id, { transaction });

      if (!clubDb) {
        throw new NotFoundException(`${Club.name}: ${updateClubData.id}`);
      }

      // If the abbreviation is changed, we need to update the teams
      if (updateClubData.abbreviation !== clubDb.abbreviation) {
        const teams = await clubDb.getTeams({
          transaction,
        });
        this.logger.debug(`updating teams ${teams.length}`);
        for (const team of teams) {
          await Team.generateName(team, { transaction });
          await team.save({ transaction });
        }
      }

      // Update club
      const result = await clubDb.update(updateClubData, { transaction });

      // Commit transaction
      await transaction.commit();

      return result;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => AddPlayerToClubResult)
  async addPlayerToClub(
    @User() user: Player,
    @Args("data") addPlayerToClubData: ClubPlayerMembershipNewInput
  ): Promise<AddPlayerToClubResult> {
    const userId = user?.id ?? null;
    const clubId = addPlayerToClubData.clubId;
    try {
      assertUUID(clubId as string, "clubId", { userId });
    } catch (e) {
      this.logger.warn({ code: ErrorCode.BAD_USER_INPUT, field: "clubId", value: clubId, userId });
      throw e;
    }

    if (
      !(await user.hasAnyPermission([`${addPlayerToClubData.clubId}_edit:club`, "edit-any:club"]))
    ) {
      throw new GraphQLError("Permission denied", {
        extensions: { code: ErrorCode.PERMISSION_DENIED },
      });
    }

    const transaction = await this._sequelize.transaction();
    try {
      const club = await Club.findByPk(addPlayerToClubData.clubId, { transaction });
      if (!club) {
        throw new GraphQLError("Club not found", {
          extensions: { code: ErrorCode.CLUB_NOT_FOUND, clubId: addPlayerToClubData.clubId },
        });
      }

      const player = await Player.findByPk(addPlayerToClubData.playerId, { transaction });
      if (!player) {
        throw new GraphQLError("Player not found", {
          extensions: { code: ErrorCode.PLAYER_NOT_FOUND, playerId: addPlayerToClubData.playerId },
        });
      }

      const confirmed = await user.hasAnyPermission(["change:transfer"]);

      const result = await this.clubMembershipService.upsertMembership({
        clubId: addPlayerToClubData.clubId as string,
        playerId: addPlayerToClubData.playerId as string,
        start: addPlayerToClubData.start as Date,
        end: addPlayerToClubData.end,
        membershipType: addPlayerToClubData.membershipType as string,
        confirmed,
        transaction,
      });

      await transaction.commit();
      return result;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }
  @Authorize(clubClaim(Permission.EditClub, clubOfMembership), globalClaim(Permission.EditAnyClub))
  @Mutation(() => Boolean)
  async updateClubPlayerMembership(
    @User() user: Player,
    @Args("data")
    updateClubPlayerMembershipData: ClubPlayerMembershipUpdateInput
  ) {
    const membershipId = updateClubPlayerMembershipData.id;
    const membership =
      membershipId && IsUUID(membershipId)
        ? await ClubPlayerMembership.findByPk(membershipId)
        : null;

    if (!membership) {
      throw membershipNotFound(membershipId);
    }

    const changes = await this.membershipChanges(user, membership, updateClubPlayerMembershipData);

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      await membership.update(changes, {
        transaction,
      });

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  /**
   * Confirms a membership, for example after a transfer (BAD-469). A club
   * admin cannot confirm through `updateClubPlayerMembership`.
   */
  @Authorize(globalClaim(Permission.ChangeTransfer))
  @Mutation(() => Boolean)
  async confirmClubPlayerMembership(@Args("id", { type: () => ID }) id: string) {
    const membership = IsUUID(id) ? await ClubPlayerMembership.findByPk(id) : null;
    if (!membership) {
      throw membershipNotFound(id);
    }
    if (membership.confirmed) {
      return true;
    }

    const transaction = await this._sequelize.transaction();
    try {
      await membership.update({ confirmed: true }, { transaction });
      await transaction.commit();
      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  /**
   * The columns an update writes. The player never changes. Moving to another
   * club needs a global club admin and drops the confirmation unless the caller
   * may confirm. Changing the confirmation needs `change:transfer`, and so does
   * keeping it while the membership is made to run longer (an earlier start, a
   * later or removed end). Values equal to the stored ones are not a change, so
   * a form that sends everything back keeps working.
   */
  private async membershipChanges(
    user: Player,
    membership: ClubPlayerMembership,
    data: ClubPlayerMembershipUpdateInput
  ) {
    const changes: Partial<
      Pick<ClubPlayerMembership, "start" | "end" | "membershipType" | "clubId" | "confirmed">
    > = {};
    if (data.start != null) changes.start = data.start;
    if (data.end !== undefined) changes.end = data.end;
    if (data.membershipType != null) changes.membershipType = data.membershipType;

    const mayConfirm = await user.hasAnyPermission(["change:transfer"]);

    if (data.clubId !== undefined && data.clubId !== membership.clubId) {
      if (!data.clubId || !IsUUID(data.clubId)) {
        throw badUserInput("clubId must be a club id", "clubId");
      }
      if (!(await user.hasAnyPermission(["edit-any:club"]))) {
        throw badUserInput("Moving a membership to another club needs edit-any:club", "clubId");
      }
      if (!(await Club.findByPk(data.clubId, { attributes: ["id"] }))) {
        throw new GraphQLError("Club not found", {
          extensions: { code: ErrorCode.CLUB_NOT_FOUND, clubId: data.clubId },
        });
      }
      changes.clubId = data.clubId;
      if (!mayConfirm) changes.confirmed = false;
    }

    if (data.confirmed != null && data.confirmed !== !!membership.confirmed) {
      if (!mayConfirm) {
        throw badUserInput("Changing the confirmation needs change:transfer", "confirmed");
      }
      changes.confirmed = data.confirmed;
    }

    if (!mayConfirm && membership.confirmed && runsLonger(membership, changes)) {
      changes.confirmed = false;
    }

    return changes;
  }

  @Mutation(() => Boolean)
  async removePlayerFromClub(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    const membership = await ClubPlayerMembership.findByPk(id);

    if (!membership) {
      throw new GraphQLError("Membership not found", {
        extensions: { code: ErrorCode.MEMBERSHIP_NOT_FOUND, membershipId: id },
      });
    }

    if (!(await user.hasAnyPermission([`${membership.clubId}_edit:club`, "edit-any:club"]))) {
      throw new GraphQLError("Permission denied", {
        extensions: { code: ErrorCode.PERMISSION_DENIED },
      });
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      // remove membership
      await membership.destroy({ transaction });
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "ClubPlayerMembership",
          id: membership.id,
          before: { clubId: membership.clubId, playerId: membership.playerId },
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

@Resolver(() => ClubWithPlayerMembershipType)
export class ClubPlayerResolver extends ClubsResolver {
  @ResolveField(() => ClubPlayerMembership, { nullable: true })
  async clubMembership(
    @Parent() club: Club & { ClubPlayerMembership: ClubPlayerMembership }
  ): Promise<ClubPlayerMembership> {
    return club.ClubPlayerMembership;
  }
}

function membershipNotFound(membershipId?: string) {
  return new GraphQLError("Membership not found", {
    extensions: { code: ErrorCode.MEMBERSHIP_NOT_FOUND, membershipId },
  });
}

function badUserInput(message: string, field: string) {
  return new GraphQLError(message, { extensions: { code: ErrorCode.BAD_USER_INPUT, field } });
}

/** Whether the new dates make the membership start earlier or end later. */
function runsLonger(
  membership: Pick<ClubPlayerMembership, "start" | "end">,
  changes: { start?: Date; end?: Date | null }
) {
  const startsEarlier =
    changes.start != null &&
    membership.start != null &&
    new Date(changes.start).getTime() < new Date(membership.start).getTime();
  const endsLater =
    changes.end !== undefined &&
    membership.end != null &&
    (changes.end === null || new Date(changes.end).getTime() > new Date(membership.end).getTime());
  return startsEarlier || endsLater;
}
