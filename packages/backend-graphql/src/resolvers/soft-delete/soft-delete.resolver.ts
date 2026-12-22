import { Authorize, globalClaim, Permission, User } from "@badman/backend-authorization";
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
  Team,
} from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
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

const MODELS: Record<SoftDeletableEntity, ModelCtor<SoftDeletedModel>> = {
  Club: Club as unknown as ModelCtor<SoftDeletedModel>,
  Player: Player as unknown as ModelCtor<SoftDeletedModel>,
  Team: Team as unknown as ModelCtor<SoftDeletedModel>,
  Location: Location as unknown as ModelCtor<SoftDeletedModel>,
  EventCompetition: EventCompetition as unknown as ModelCtor<SoftDeletedModel>,
  EventTournament: EventTournament as unknown as ModelCtor<SoftDeletedModel>,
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
 * needs the global claim that deletes that type for any club; listing needs one of them.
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
    @Args("entity", { type: () => DeletedRecordEntity }) entity: DeletedRecordEntity,
    @Args("take", { type: () => Int, nullable: true }) take?: number,
    @Args("skip", { type: () => Int, nullable: true }) skip?: number
  ): Promise<PagedDeletedRecord> {
    const name = entity as SoftDeletableEntity;
    const { count, rows } = await MODELS[name].findAndCountAll({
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
   * with this id; RESTORE_CONFLICT when an active record has taken one of its unique keys.
   */
  private async restore(entity: SoftDeletableEntity, id: string, user: Player) {
    assertUUID(id, "id", { userId: user?.id ?? null });

    const transaction = await this._sequelize.transaction();
    try {
      const record = await MODELS[entity].findByPk(id, { paranoid: false, transaction });
      if (!record?.deletedAt || !(await restoreDeleted(entity, id, transaction))) {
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
      return record.reload();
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
  }
}
