import {
  Claim,
  Club,
  EventCompetition,
  EventTournament,
  Player,
  Role,
  RoleNewInput,
  RoleUpdateInput,
  Team,
} from "@badman/backend-database";
import { LoggingAction, SecurityType } from "@badman/utils";
import {
  ForbiddenException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { Sequelize } from "sequelize-typescript";
import { Authorize, globalClaim, User, Permission } from "@badman/backend-authorization";
import { GraphQLError } from "graphql";
import { AuditService } from "@badman/backend-database";
import { ErrorCode, ListArgs, assertUUID } from "../../utils";

/** What an audit entry keeps of a role (BAD-473). */
function roleFields(role: Role) {
  return {
    name: role.name,
    description: role.description,
    locked: !!role.locked,
    linkId: role.linkId,
    linkType: role.linkType,
  };
}

@Resolver(() => Role)
export class RoleResolver {
  private readonly logger = new Logger(RoleResolver.name);
  constructor(private _sequelize: Sequelize) {}

  @Query(() => Role)
  async role(@Args("id", { type: () => ID }) id: string): Promise<Role> {
    const role = await Role.findByPk(id);

    if (!role) {
      throw new NotFoundException(id);
    }
    return role;
  }

  @Query(() => [Role])
  async roles(@Args() listArgs: ListArgs): Promise<Role[]> {
    return Role.findAll(ListArgs.toFindOptions(listArgs));
  }

  @ResolveField(() => [Player])
  async players(
    @User() user: Player,
    @Parent() role: Role,
    @Args() listArgs: ListArgs
  ): Promise<Player[]> {
    // Who holds a role says what that player may do, so only the people who manage the role read it.
    if (!(await user.hasAnyPermission(this.roleMemberReaders(role)))) {
      return [];
    }
    return role.getPlayers(ListArgs.toFindOptions(listArgs));
  }

  private roleMemberReaders(role: Role): string[] {
    return [
      "edit:claims",
      `${role.linkId}_edit:role`,
      `${role.linkId}_edit:${role.linkType}`,
      "edit-any:club",
      ...(role.linkType === SecurityType.COMPETITION ? ["edit:competition"] : []),
    ];
  }

  @ResolveField(() => [Claim])
  async claims(@Parent() role: Role, @Args() listArgs: ListArgs): Promise<Claim[]> {
    return role.getClaims(ListArgs.toFindOptions(listArgs));
  }

  @Mutation(() => Role)
  async updateRole(@User() user: Player, @Args("data") updateRoleData: RoleUpdateInput) {
    const dbRole = await Role.findByPk(updateRoleData.id);
    if (!dbRole) {
      throw new NotFoundException(`${Role.name}: ${updateRoleData.id}`);
    }

    if (
      !(await user.hasAnyPermission([
        `${dbRole.linkId}_edit:role`,
        `${dbRole.linkId}_edit:${dbRole.linkType}}`,
        "edit-any:club",
      ]))
    ) {
      throw new UnauthorizedException(`You do not have permission to edit this club`);
    }
    await assertLockedRoleEditable(user, dbRole);
    const { claims, ...fields } = updateRoleData;
    const changes: Partial<Pick<Role, "name" | "description" | "locked">> = {};
    if (fields.name !== undefined) changes.name = fields.name;
    if (fields.description !== undefined) changes.description = fields.description;
    if (fields.locked != null && fields.locked !== !!dbRole.locked) {
      if (!(await user.hasAnyPermission(["edit:claims"]))) {
        throw badUserInput("Locking or unlocking a role needs edit:claims", "locked");
      }
      changes.locked = fields.locked;
    }

    const transaction = await this._sequelize.transaction();
    try {
      const before: Record<string, unknown> = roleFields(dbRole);
      if (claims) {
        before["claimIds"] = (await dbRole.getClaims({ attributes: ["id"], transaction })).map(
          (c) => c.id
        );
      }

      await dbRole.update(changes, { transaction });

      // Without `claims` the role keeps its claims.
      if (claims) {
        await dbRole.setClaims(
          claims.map((c) => c.id),
          { transaction }
        );
      }

      await AuditService.record(
        {
          action: LoggingAction.RoleChanged,
          actorId: user.id,
          entity: "Role",
          id: dbRole.id,
          before,
          after: {
            ...roleFields(dbRole),
            ...(claims ? { claimIds: claims.map((c) => c.id) } : {}),
          },
        },
        transaction
      );

      await transaction.commit();
      return dbRole;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  /**
   * Links a role to another entity of the same type, for example another club
   * (BAD-469). Every holder of the role then holds its claims there, so only
   * `edit:claims` holders may do this.
   */
  @Authorize(globalClaim(Permission.EditClaims))
  @Mutation(() => Role)
  async relinkRole(
    @User() user: Player,
    @Args("roleId", { type: () => ID }) roleId: string,
    @Args("linkId", { type: () => ID }) linkId: string
  ) {
    assertUUID(roleId, "roleId");
    assertUUID(linkId, "linkId");

    const dbRole = await Role.findByPk(roleId);
    if (!dbRole) {
      throw new NotFoundException(`${Role.name}: ${roleId}`);
    }

    const target = LINK_TARGETS[dbRole.linkType as SecurityType];
    if (!target) {
      throw badUserInput(`A ${dbRole.linkType ?? "unlinked"} role cannot be relinked`, "roleId");
    }
    if (!(await target.findByPk(linkId, { attributes: ["id"] }))) {
      throw badUserInput(`No ${dbRole.linkType} with this id`, "linkId");
    }

    const transaction = await this._sequelize.transaction();
    try {
      const before = { linkId: dbRole.linkId };
      await dbRole.update({ linkId }, { transaction });
      await AuditService.record(
        {
          action: LoggingAction.RoleChanged,
          actorId: user.id,
          entity: "Role",
          id: dbRole.id,
          before,
          after: { linkId },
        },
        transaction
      );
      await transaction.commit();
      return dbRole;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => Boolean)
  async deleteRole(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    const dbRole = await Role.findByPk(id);
    if (!dbRole) {
      throw new NotFoundException(`${Role.name}: ${id}`);
    }

    if (
      !(await user.hasAnyPermission([
        `${dbRole.linkId}_edit:role`,
        `${dbRole.linkId}_edit:${dbRole.linkType}}`,
        "edit-any:club",
      ]))
    ) {
      throw new UnauthorizedException(`You do not have permission to edit this club`);
    }
    await assertLockedRoleEditable(user, dbRole);
    const transaction = await this._sequelize.transaction();
    try {
      // What the role granted and to whom, read before the delete removes the links.
      const claimIds = (await dbRole.getClaims({ attributes: ["id"], transaction })).map(
        (c) => c.id
      );
      const memberIds = (await dbRole.getPlayers({ attributes: ["id"], transaction })).map(
        (p) => p.id
      );
      await dbRole.destroy({ transaction });
      await AuditService.record(
        {
          action: LoggingAction.RoleDeleted,
          actorId: user.id,
          entity: "Role",
          id: dbRole.id,
          before: { ...roleFields(dbRole), claimIds, memberIds },
        },
        transaction
      );
      await transaction.commit();
      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => Role)
  async createRole(@User() user: Player, @Args("data") createRoleData: RoleNewInput) {
    if (
      !(await user.hasAnyPermission([
        `${createRoleData.linkId}_edit:role`,
        `${createRoleData.linkId}_edit:${createRoleData.linkType}}`,
        "edit-any:club",
      ]))
    ) {
      throw new UnauthorizedException(`You do not have permission to edit this club`);
    }
    if (createRoleData.locked && !(await user.hasAnyPermission(["edit:claims"]))) {
      throw badUserInput("Creating a locked role needs edit:claims", "locked");
    }

    const transaction = await this._sequelize.transaction();
    try {
      const dbRole = await Role.create(
        { ...createRoleData },
        {
          transaction,
        }
      );

      await dbRole.setClaims(
        createRoleData?.claims?.map((c) => c.id),
        { transaction }
      );

      await AuditService.record(
        {
          action: LoggingAction.RoleChanged,
          actorId: user.id,
          entity: "Role",
          id: dbRole.id,
          before: null,
          after: {
            ...roleFields(dbRole),
            claimIds: createRoleData?.claims?.map((c) => c.id) ?? [],
          },
        },
        transaction
      );

      await transaction.commit();
      return dbRole;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Mutation(() => Boolean)
  async addPlayerToRole(
    @User() user: Player,
    @Args("roleId", { type: () => ID }) roleId: string,
    @Args("playerId", { type: () => ID }) playerId: string
  ) {
    const dbRole = await Role.findByPk(roleId);

    if (!dbRole) {
      throw new NotFoundException(`${Role.name}: ${roleId}`);
    }

    if (
      !(await user.hasAnyPermission([
        `${dbRole.linkId}_edit:role`,
        `${dbRole.linkId}_edit:${dbRole.linkType}}`,
        "edit-any:club",
      ]))
    ) {
      throw new UnauthorizedException(`You do not have permission to edit this club`);
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const dbPlayer = await Player.findByPk(playerId, {
        transaction,
      });

      if (!dbPlayer) {
        throw new NotFoundException(`${Player.name}: ${playerId}`);
      }

      const alreadyMember = await dbRole.hasPlayer(dbPlayer, { transaction });
      await dbRole.addPlayer(dbPlayer, {
        transaction,
      });
      if (!alreadyMember) {
        await AuditService.record(
          {
            action: LoggingAction.RoleMembersChanged,
            actorId: user.id,
            entity: "Role",
            id: dbRole.id,
            after: { added: [dbPlayer.id] },
          },
          transaction
        );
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

  @Mutation(() => Boolean)
  async updateRolePlayers(
    @User() user: Player,
    @Args("roleId", { type: () => ID }) roleId: string,
    @Args("playerIds", { type: () => [ID] }) playerIds: string[]
  ) {
    const dbRole = await Role.findByPk(roleId, { include: [Player] });

    if (!dbRole) {
      throw new NotFoundException(`${Role.name}: ${roleId}`);
    }

    if (
      !(await user.hasAnyPermission([
        `${dbRole.linkId}_edit:role`,
        `${dbRole.linkId}_edit:${dbRole.linkType}`,
        "edit-any:club",
      ]))
    ) {
      throw new UnauthorizedException(`You do not have permission to edit this club`);
    }

    // Start transaction
    const transaction = await this._sequelize.transaction();
    try {
      // Fetch players
      const dbPlayers = await Player.findAll({
        where: { id: playerIds },
        transaction,
      });

      if (dbPlayers.length !== playerIds.length) {
        throw new NotFoundException(`Some players were not found`);
      }

      // Update role players
      const memberIds = new Set((dbRole.players ?? []).map((p) => p.id));
      const added = dbPlayers.map((p) => p.id).filter((id) => !memberIds.has(id));
      await dbRole.addPlayers(dbPlayers, { transaction });
      if (added.length > 0) {
        await AuditService.record(
          {
            action: LoggingAction.RoleMembersChanged,
            actorId: user.id,
            entity: "Role",
            id: dbRole.id,
            after: { added },
          },
          transaction
        );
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

  @Mutation(() => Boolean)
  async removePlayerFromRole(
    @User() user: Player,
    @Args("roleId", { type: () => ID }) roleId: string,
    @Args("playerId", { type: () => ID }) playerId: string
  ) {
    const dbRole = await Role.findByPk(roleId);

    if (!dbRole) {
      throw new NotFoundException(`${Role.name}: ${roleId}`);
    }

    if (
      !(await user.hasAnyPermission([
        `${dbRole.linkId}_edit:role`,
        `${dbRole.linkId}_edit:${dbRole.linkType}}`,
        "edit-any:club",
      ]))
    ) {
      throw new UnauthorizedException(`You do not have permission to edit this club`);
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const dbPlayer = await Player.findByPk(playerId, {
        transaction,
      });

      if (!dbPlayer) {
        throw new NotFoundException(`${Player.name}: ${playerId}`);
      }

      if (dbRole.locked && !(await user.hasAnyPermission(["edit:claims"]))) {
        // Lock the role row, so two removals at once cannot both see two members.
        const lockedRole = await Role.findByPk(roleId, {
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (!lockedRole || !(await lockedRole.hasPlayer(dbPlayer, { transaction }))) {
          // Not a member (any more): nothing to remove.
          await transaction.commit();
          return true;
        }
        if ((await lockedRole.countPlayer({ transaction })) <= 1) {
          throw badUserInput("A locked role keeps at least one member", "playerId");
        }
      }

      const wasMember = await dbRole.hasPlayer(dbPlayer, { transaction });
      await dbRole.removePlayer(dbPlayer, {
        transaction,
      });
      if (wasMember) {
        await AuditService.record(
          {
            action: LoggingAction.RoleMembersChanged,
            actorId: user.id,
            entity: "Role",
            id: dbRole.id,
            after: { removed: [dbPlayer.id] },
          },
          transaction
        );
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

/** The entity a role's `linkId` points to, per link type. Global roles have no link. */
const LINK_TARGETS: Partial<
  Record<SecurityType, { findByPk(id: string, options: object): Promise<unknown> }>
> = {
  [SecurityType.CLUB]: Club,
  [SecurityType.TEAM]: Team,
  [SecurityType.COMPETITION]: EventCompetition,
  [SecurityType.TOURNAMENT]: EventTournament,
};

/**
 * A locked role is a predefined system role: only claim admins (`edit:claims`)
 * change or delete it (BAD-471). Club admins may still add and remove members.
 */
async function assertLockedRoleEditable(user: Player, role: Role) {
  if (role.locked && !(await user.hasAnyPermission(["edit:claims"]))) {
    throw new ForbiddenException("This role is locked; only claim admins can change it");
  }
}

function badUserInput(message: string, field: string) {
  return new GraphQLError(message, { extensions: { code: ErrorCode.BAD_USER_INPUT, field } });
}
