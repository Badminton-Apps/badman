import { Authorize, globalClaim, holds, Permission, User } from "@badman/backend-authorization";
import {
  AuditService,
  Club,
  EventCompetition,
  EventTournament,
  Location,
  Player,
  RestoreConflictError,
  restoreDeleted,
  SoftDeletableEntity,
  softDeletableModel,
  Team,
} from "@badman/backend-database";
import { GlobalPermission, LoggingAction } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Args, ID, Int, Mutation, Query, Resolver } from "@nestjs/graphql";
import { GraphQLError } from "graphql";
import { Op } from "sequelize";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { assertUUID, ErrorCode } from "../../utils";
import { DeletedRecord, DeletedRecordEntity, PagedDeletedRecord } from "./deleted-record.object";

type SoftDeletedModel = Model & {
  id: string;
  name?: string | null;
  deletedAt?: Date | null;
  deletedById?: string | null;
};

const model = (entity: SoftDeletableEntity) =>
  softDeletableModel<ModelCtor<SoftDeletedModel>>(entity);

/** The claim that restores (and so lists) each type: the one that deletes it for any club. */
const RESTORE_CLAIM: Record<SoftDeletableEntity, GlobalPermission> = {
  Club: Permission.RemoveClub,
  Player: Permission.DeletePlayer,
  Team: Permission.EditAnyClub,
  Location: Permission.EditAnyClub,
  EventCompetition: Permission.DeleteCompetition,
  EventTournament: Permission.DeleteAnyTournament,
};

/**
 * A federation key that is unique on its own in practice but only unique together with the
 * name in the indexes: an active record with the same key blocks the restore (BAD-475).
 */
const FEDERATION_KEY: Partial<Record<SoftDeletableEntity, "memberId" | "clubId">> = {
  Player: "memberId",
  Club: "clubId",
};

/** What tells a deleted record apart in the list, next to its name. */
function summarise(entity: SoftDeletableEntity, record: SoftDeletedModel) {
  const row = record as SoftDeletedModel & Record<string, unknown>;
  switch (entity) {
    case "Player":
      return {
        name: `${row["firstName"] ?? ""} ${row["lastName"] ?? ""}`.trim(),
        detail: (row["memberId"] as string | null) ?? null,
      };
    case "Club":
      return { name: record.name ?? null, detail: row["clubId"] ? `${row["clubId"]}` : null };
    case "Team":
    case "EventCompetition":
      return { name: record.name ?? null, detail: row["season"] ? `${row["season"]}` : null };
    default:
      return { name: record.name ?? null, detail: null };
  }
}

/**
 * Soft delete (BAD-475, spec 041 FR-022 to FR-025): global admins list deleted records and
 * restore them. Every restore writes a RecordRestored audit entry. The restore of each type
 * needs the global claim that deletes that type for any club; listing a type needs that same
 * claim (the decorator lets any of them in, the query checks the one of the type).
 */
@Resolver()
export class SoftDeleteResolver {
  private readonly logger = new Logger(SoftDeleteResolver.name);

  constructor(private readonly _sequelize: Sequelize) {}

  @Authorize(
    globalClaim(Permission.RemoveClub),
    globalClaim(Permission.DeletePlayer),
    globalClaim(Permission.EditAnyClub),
    globalClaim(Permission.DeleteCompetition),
    globalClaim(Permission.DeleteAnyTournament)
  )
  @Query(() => PagedDeletedRecord, {
    description: "Deleted records of one type, most recently deleted first (global admins).",
  })
  async deletedRecords(
    @User() user: Player,
    @Args("entity", { type: () => DeletedRecordEntity }) entity: DeletedRecordEntity,
    @Args("take", { type: () => Int, nullable: true }) take?: number,
    @Args("skip", { type: () => Int, nullable: true }) skip?: number
  ): Promise<PagedDeletedRecord> {
    const name = entity as SoftDeletableEntity;
    if (!(await holds(user, RESTORE_CLAIM[name]))) {
      this.logger.warn({ code: ErrorCode.PERMISSION_DENIED, entity, userId: user?.id ?? null });
      throw new GraphQLError(
        `Listing deleted ${entity} records needs ${RESTORE_CLAIM[name].name}`,
        {
          extensions: { code: ErrorCode.PERMISSION_DENIED },
        }
      );
    }
    const { count, rows } = await model(name).findAndCountAll({
      where: { deletedAt: { [Op.ne]: null } },
      paranoid: false,
      order: [["deletedAt", "DESC"]],
      limit: Math.min(Math.max(take ?? 50, 1), 100),
      offset: Math.max(skip ?? 0, 0),
    });
    return {
      count,
      rows: rows.map(
        (record): DeletedRecord => ({
          entity,
          id: record.id,
          ...summarise(name, record),
          deletedAt: record.deletedAt as Date,
          deletedById: record.deletedById ?? null,
        })
      ),
    };
  }

  @Authorize(globalClaim(Permission.RemoveClub))
  @Mutation(() => Club)
  async restoreClub(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    return this.restore("Club", id, user);
  }

  @Authorize(globalClaim(Permission.DeletePlayer))
  @Mutation(() => Player)
  async restorePlayer(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    return this.restore("Player", id, user);
  }

  @Authorize(globalClaim(Permission.EditAnyClub))
  @Mutation(() => Team)
  async restoreTeam(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    return this.restore("Team", id, user);
  }

  @Authorize(globalClaim(Permission.EditAnyClub))
  @Mutation(() => Location)
  async restoreLocation(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    return this.restore("Location", id, user);
  }

  @Authorize(globalClaim(Permission.DeleteCompetition))
  @Mutation(() => EventCompetition)
  async restoreEventCompetition(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    return this.restore("EventCompetition", id, user);
  }

  @Authorize(globalClaim(Permission.DeleteAnyTournament))
  @Mutation(() => EventTournament)
  async restoreEventTournament(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    return this.restore("EventTournament", id, user);
  }

  /**
   * Restores one deleted record with an audit entry. NOT_FOUND when there is no deleted record
   * with this id; RESTORE_CONFLICT when an active record has taken one of its unique keys, or
   * has the same member id or club number. The unique indexes stay the backstop for a race.
   */
  private async restore(entity: SoftDeletableEntity, id: string, user: Player) {
    assertUUID(id, "id", { userId: user?.id ?? null });

    const transaction = await this._sequelize.transaction();
    let record: SoftDeletedModel | null;
    try {
      record = await model(entity).findByPk(id, { paranoid: false, transaction });
      if (!record?.deletedAt) {
        throw new GraphQLError(`No deleted ${entity} ${id}`, {
          extensions: { code: ErrorCode.NOT_FOUND, entity, id },
        });
      }
      const key = FEDERATION_KEY[entity];
      const value = key ? (record as SoftDeletedModel & Record<string, unknown>)[key] : null;
      if (key && value !== null && value !== undefined && value !== "") {
        const active = await model(entity).findOne({
          attributes: ["id"],
          where: { [key]: value },
          transaction,
        });
        if (active) {
          throw new RestoreConflictError(entity, id);
        }
      }
      if (!(await restoreDeleted(entity, id, transaction))) {
        throw new GraphQLError(`No deleted ${entity} ${id}`, {
          extensions: { code: ErrorCode.NOT_FOUND, entity, id },
        });
      }
      await AuditService.record(
        {
          action: LoggingAction.RecordRestored,
          actorId: user.id,
          entity,
          id,
          before: { deletedAt: record.deletedAt, deletedById: record.deletedById ?? null },
        },
        transaction
      );
      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      if (error instanceof RestoreConflictError) {
        this.logger.warn({ code: ErrorCode.RESTORE_CONFLICT, entity, id, userId: user.id });
        throw new GraphQLError(error.message, {
          extensions: { code: ErrorCode.RESTORE_CONFLICT, entity, id },
        });
      }
      throw error;
    }
    // After the commit: a failing reload is not a failed restore, and must not roll it back.
    return record.reload();
  }
}
