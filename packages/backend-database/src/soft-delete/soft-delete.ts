import { LoggingAction } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Op, Transaction, UniqueConstraintError } from "sequelize";
import { ModelCtor } from "sequelize-typescript";
import { AuditService } from "../audit/audit.service";
import { Club } from "../models/club.model";
import { EventCompetition } from "../models/event/competition/event-competition.model";
import { Location } from "../models/event/location.model";
import { EventTournament } from "../models/event/tournament/event-tournament.model";
import { Player } from "../models/player.model";
import { Team } from "../models/team.model";
import { isEventTreeEntity, restoreEventTree, softDeleteEventTree } from "./event-tree";

/**
 * Soft delete (BAD-475, spec 041 FR-022 to FR-025, research R11). These six models are
 * paranoid: deleting one sets "deletedAt", and normal queries no longer return it. The record
 * and everything that refers to it stay, so a global admin can restore it, and a sync that
 * finds it at the federation restores it instead of creating a duplicate.
 */
export const SOFT_DELETABLE_ENTITIES = [
  "Club",
  "Player",
  "Team",
  "Location",
  "EventCompetition",
  "EventTournament",
] as const;

export type SoftDeletableEntity = (typeof SOFT_DELETABLE_ENTITIES)[number];

/** The columns every soft-deletable record has. */
export interface SoftDeletable {
  id: string;
  deletedAt?: Date | null;
  deletedById?: string | null;
}

interface SoftDeletableModel {
  update(
    values: Record<string, unknown>,
    options: {
      where: Record<string, unknown>;
      transaction: Transaction;
      paranoid?: boolean;
      hooks: false;
    }
  ): Promise<[affectedCount: number]>;
}

const MODEL_CLASSES = {
  Club,
  Player,
  Team,
  Location,
  EventCompetition,
  EventTournament,
} satisfies Record<SoftDeletableEntity, unknown>;

const MODELS = MODEL_CLASSES as unknown as Record<SoftDeletableEntity, SoftDeletableModel>;

/**
 * The model class of a soft-deletable type: the one map from type to model, for code that
 * lists or restores records by type (BAD-475).
 */
export function softDeletableModel<M extends ModelCtor = ModelCtor>(
  entity: SoftDeletableEntity
): M {
  return MODEL_CLASSES[entity] as unknown as M;
}

/** A restore that would give a key (slug, member id, login, club number) to a second record. */
export class RestoreConflictError extends Error {
  constructor(
    readonly entity: SoftDeletableEntity,
    readonly id: string,
    readonly cause?: Error
  ) {
    super(`${entity} ${id} cannot be restored: an active ${entity} has the same key`);
    this.name = "RestoreConflictError";
  }
}

/**
 * Marks records as deleted and keeps who deleted them, in one update. Records that are already
 * deleted are left as they are. Returns how many records were marked. The caller writes the
 * audit entries, because it knows what to keep of the record.
 */
export async function softDelete(
  entity: SoftDeletableEntity,
  ids: string[],
  actorId: string | undefined,
  transaction: Transaction
): Promise<number> {
  if (ids.length === 0) return 0;
  const at = new Date();
  // paranoid (the default) limits the update to records that are not deleted yet.
  const [count] = await MODELS[entity].update(
    { deletedAt: at, deletedById: actorId ?? null },
    { where: { id: ids }, transaction, hooks: false }
  );
  // A removed event hides its sub-events, draws, encounters, games and entries with it
  // (BAD-506). Only the events this call removed: their "deletedAt" is `at`.
  if (count > 0 && isEventTreeEntity(entity)) {
    const removed = await softDeletableModel(entity).findAll({
      attributes: ["id"],
      where: { id: ids, deletedAt: at },
      paranoid: false,
      transaction,
    });
    await softDeleteEventTree(
      entity,
      removed.map((event) => (event as unknown as SoftDeletable).id),
      at,
      transaction
    );
  }
  return count;
}

/**
 * Restores one deleted record. Returns false when there is no deleted record with this id.
 * Throws RestoreConflictError when an active record has taken one of its unique keys in the
 * meantime; the transaction can no longer be used then.
 */
export async function restoreDeleted(
  entity: SoftDeletableEntity,
  id: string,
  transaction: Transaction
): Promise<boolean> {
  try {
    // The tree of a removed event comes back with it (BAD-506): the rows hidden at the same
    // moment, matched while the event still has its "deletedAt".
    if (isEventTreeEntity(entity)) {
      await restoreEventTree(entity, id, transaction);
    }
    const [count] = await MODELS[entity].update(
      { deletedAt: null, deletedById: null },
      {
        where: { id, deletedAt: { [Op.ne]: null } },
        paranoid: false,
        transaction,
        hooks: false,
      }
    );
    return count > 0;
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw new RestoreConflictError(entity, id, error);
    }
    throw error;
  }
}

/** Active records first, so a lookup that also returns deleted records prefers an active one. */
export function activeFirst<T extends SoftDeletable>(records: T[]): T[] {
  return [...records].sort((a, b) => Number(!!a.deletedAt) - Number(!!b.deletedAt));
}

/**
 * For sync jobs, which look records up including deleted ones (paranoid: false): restores the
 * deleted records among the ones the federation still has, each with a RecordRestored audit
 * entry without an actor. Active records are skipped. Each restore runs in its own savepoint:
 * when an active record has taken the key in the meantime, the record stays deleted and the
 * sync carries on.
 *
 * Returns the ids of the records that stay deleted, for the caller to report with
 * logStillDeleted(): the sync still links its games, entries or places to them.
 *
 * Without a transaction, one is opened for the restores.
 */
export async function restoreForSync<T extends SoftDeletable>(
  entity: SoftDeletableEntity,
  records: (T | null | undefined)[],
  transaction?: Transaction
): Promise<string[]> {
  const deleted = [
    ...new Map(
      records.filter((r): r is T => !!r?.deletedAt).map((record) => [record.id, record])
    ).values(),
  ];
  if (deleted.length === 0) return [];

  const stillDeleted: string[] = [];
  const sequelize = Player.sequelize;
  if (!sequelize) throw new Error("Sequelize is not initialised");

  const run = async (outer: Transaction) => {
    for (const record of deleted) {
      try {
        await sequelize.transaction({ transaction: outer }, async (savepoint) => {
          if (!(await restoreDeleted(entity, record.id, savepoint))) return;
          await AuditService.record(
            {
              action: LoggingAction.RecordRestored,
              entity,
              id: record.id,
              before: { deletedAt: record.deletedAt, deletedById: record.deletedById ?? null },
              after: { restoredBy: "sync" },
            },
            savepoint
          );
        });
      } catch (error) {
        if (error instanceof RestoreConflictError) {
          stillDeleted.push(record.id);
          continue;
        }
        throw error;
      }
      setActive(record);
    }
  };

  if (transaction) {
    await run(transaction);
  } else {
    await sequelize.transaction(run);
  }
  return stillDeleted;
}

/**
 * Logs, at error level so it reaches Sentry, the records a sync could not restore: an active
 * record has their key. The sync keeps using the deleted record, so an admin resolves the key
 * by hand (restore after fixing the other record, or leave it deleted).
 */
export function logStillDeleted(
  log: Pick<Logger, "error">,
  entity: SoftDeletableEntity,
  ids: string[]
): void {
  if (ids.length === 0) return;
  log.error(
    `${entity} ${ids.join(", ")} stay deleted during the sync: an active record has their key`
  );
}

/** Keeps a loaded record in step with the restore, so a later save does not undo it. */
function setActive(record: SoftDeletable) {
  const instance = record as SoftDeletable & {
    setDataValue?: (key: string, value: unknown) => void;
  };
  if (typeof instance.setDataValue === "function") {
    instance.setDataValue("deletedAt", null);
    instance.setDataValue("deletedById", null);
  } else {
    instance.deletedAt = null;
    instance.deletedById = null;
  }
}
