import { RequestContext } from "@badman/backend-logging";
import { LoggingAction } from "@badman/utils";
import { Transaction } from "sequelize";
import { Logging } from "../models/system/logging.model";

/** The records an audit entry can be about: the model name of the changed record. */
export type AuditEntity =
  | "Club"
  | "ClubPlayerMembership"
  | "EventCompetition"
  | "EventTournament"
  | "Faq"
  | "Location"
  | "Player"
  | "ProfileClaimRequest"
  | "RankingGroup"
  | "RankingPlace"
  | "RankingPoint"
  | "RankingSystem"
  | "Role"
  | "Team";

export interface AuditEntry {
  action: LoggingAction;
  /** The player who made the change; none for a change made by a job. */
  actorId?: string;
  entity: AuditEntity;
  id: string;
  before?: unknown;
  after?: unknown;
}

/**
 * Audit entries for changes to permissions and records (spec 041, R16): rows in `system."Logs"`
 * written in the transaction of the change, so the entry and the change commit or roll back
 * together.
 *
 * `playerId` links the entry to the actor, and `meta.actorId` keeps that id when the link is
 * cleared (the player is removed). Nothing about an entry depends on the changed record still
 * existing.
 */
export class AuditService {
  static async record(entry: AuditEntry, transaction: Transaction): Promise<void> {
    await Logging.create(AuditService.row(entry), { transaction });
  }

  /** Several entries in one insert, e.g. one per record of a bulk delete. */
  static async recordMany(entries: AuditEntry[], transaction: Transaction): Promise<void> {
    if (entries.length === 0) return;
    await Logging.bulkCreate(entries.map(AuditService.row), { transaction });
  }

  private static row({ action, actorId, entity, id, before, after }: AuditEntry) {
    // A profile removed in this transaction cannot be linked to.
    const actorRemoved =
      action === LoggingAction.RecordDeleted && entity === "Player" && id === actorId;
    return {
      action,
      playerId: actorId && !actorRemoved ? actorId : undefined,
      meta: {
        entity,
        id,
        actorId: actorId ?? null,
        before: before ?? null,
        after: after ?? null,
        requestId: RequestContext.currentRequestId() ?? null,
      },
    };
  }
}
