import { GraphQLError } from "graphql";
import { ForeignKeyConstraintError } from "sequelize";
import { ErrorCode } from "./error-codes";

/**
 * A club with teams, or a team with encounters, cannot be deleted: those foreign keys are
 * ON DELETE RESTRICT (BAD-472, specs/041-s4-authorization-hygiene research R10). Turns the
 * database's refusal into HAS_HISTORY, so a client gets a stable code instead of an internal
 * error. Any other error is rethrown unchanged.
 */
export function refuseWhenHasHistory(error: unknown, entity: string, id: string | number): never {
  if (error instanceof ForeignKeyConstraintError) {
    throw new GraphQLError(`${entity} ${id} still has history and cannot be deleted`, {
      extensions: { code: ErrorCode.HAS_HISTORY, entity, id },
    });
  }
  throw error;
}
