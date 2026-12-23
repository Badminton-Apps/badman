import { Club, Player } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { Op, Transaction } from "sequelize";
import { ErrorCode } from "./error-codes";

/**
 * A club or player created by hand with the federation key of a deleted one (club number,
 * member id) would be a silent duplicate (spec 041, US5 scenario 3). Refuses with
 * DELETED_RECORD_EXISTS, so the caller can have the deleted record restored instead (BAD-475).
 */
export async function refuseKeyOfDeleted(
  entity: "Club" | "Player",
  field: "clubId" | "memberId",
  value: string | number | null | undefined,
  transaction: Transaction
): Promise<void> {
  if (value === null || value === undefined || value === "") return;
  const model = (entity === "Club" ? Club : Player) as unknown as typeof Club;
  const deleted = await model.findOne({
    attributes: ["id"],
    where: { [field]: value, deletedAt: { [Op.ne]: null } },
    paranoid: false,
    transaction,
  });
  if (deleted) {
    throw new GraphQLError(`A deleted ${entity} has this ${field}; restore it instead`, {
      extensions: { code: ErrorCode.DELETED_RECORD_EXISTS, entity, id: deleted.id, field },
    });
  }
}
