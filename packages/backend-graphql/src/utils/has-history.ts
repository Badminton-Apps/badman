import { GraphQLError } from "graphql";
import { ForeignKeyConstraintError } from "sequelize";
import { ErrorCode } from "./error-codes";

/**
 * The foreign keys that are ON DELETE RESTRICT so a record with history cannot be deleted
 * (BAD-472, specs/041-s4-authorization-hygiene research R10). The migration
 * 20261222100000-safe_delete_foreign_keys gives them these names.
 */
const HISTORY_KEYS = new Set([
  "Teams_clubId_fkey",
  "EncounterCompetitions_homeTeamId_fkey",
  "EncounterCompetitions_awayTeamId_fkey",
]);

/**
 * True when Postgres refused to delete a club with teams or a team with encounters. An insert or
 * update that points to a missing record violates the same keys, but its message starts with
 * "insert or update", so it is not a history refusal.
 */
export function isHistoryRefusal(error: unknown): error is ForeignKeyConstraintError {
  if (!(error instanceof ForeignKeyConstraintError)) {
    return false;
  }
  const constraint = typeof error.index === "string" ? error.index : undefined;
  const message = error.parent?.message || error.message || "";
  return (
    constraint !== undefined &&
    HISTORY_KEYS.has(constraint) &&
    message.startsWith("update or delete on table")
  );
}

/** HAS_HISTORY with `details` as its extensions (always including `entity`). */
export function hasHistoryError(details: { entity: string; [key: string]: unknown }): GraphQLError {
  return new GraphQLError(`${details.entity} still has history and cannot be deleted`, {
    extensions: { code: ErrorCode.HAS_HISTORY, ...details },
  });
}

/**
 * Turns the database's refusal to delete a record with history into HAS_HISTORY, so a client
 * gets a stable code instead of an internal error. Any other error is rethrown unchanged.
 */
export function refuseWhenHasHistory(
  error: unknown,
  details: { entity: string; [key: string]: unknown }
): never {
  if (isHistoryRefusal(error)) {
    throw hasHistoryError(details);
  }
  throw error;
}
