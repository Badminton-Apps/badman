import { Logging } from "@badman/backend-database";
import { RequestContext } from "@badman/backend-logging";
import { LoggingAction } from "@badman/utils";
import { Transaction } from "sequelize";

export interface AuditEntry {
  action: LoggingAction;
  /** The player who made the change; none for a change made by a job. */
  actorId?: string;
  /** The model name of the changed record, e.g. `Club`. */
  entity: string;
  id: string;
  before?: unknown;
  after?: unknown;
}

/**
 * Audit entries for changes to permissions and records (spec 041, R16): a row in
 * `system."Logs"` written in the transaction of the change, so the entry and the change
 * commit or roll back together.
 *
 * The entry links to the actor through `playerId`, and `meta` holds the actor id as well: the
 * link is cleared when that profile is removed, the id stays. Nothing about the entry depends on
 * the changed record still existing.
 */
export class AuditService {
  static async record(entry: AuditEntry, transaction?: Transaction): Promise<void> {
    const { action, actorId, entity, id, before, after } = entry;
    // A profile removed in this transaction cannot be linked to.
    const actorRemoved =
      action === LoggingAction.RecordDeleted && entity === "Player" && id === actorId;

    await Logging.create(
      {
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
      },
      { transaction }
    );
  }
}
