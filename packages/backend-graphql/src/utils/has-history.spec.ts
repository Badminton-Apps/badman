import { GraphQLError } from "graphql";
import { ForeignKeyConstraintError } from "sequelize";
import { ErrorCode } from "./error-codes";
import { refuseWhenHasHistory } from "./has-history";

describe("refuseWhenHasHistory (BAD-472)", () => {
  const fkError = () =>
    new ForeignKeyConstraintError({
      message: 'update or delete on table "Teams" violates foreign key constraint',
      table: "EncounterCompetitions",
      index: "EncounterCompetitions_homeTeamId_fkey",
    });

  it("turns a foreign key refusal into HAS_HISTORY with the entity and its id", () => {
    try {
      refuseWhenHasHistory(fkError(), "Team", "team-1");
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e).toBeInstanceOf(GraphQLError);
      expect(e.extensions["code"]).toBe(ErrorCode.HAS_HISTORY);
      expect(e.extensions["entity"]).toBe("Team");
      expect(e.extensions["id"]).toBe("team-1");
    }
  });

  it("rethrows any other error unchanged", () => {
    const other = new Error("boom");
    expect(() => refuseWhenHasHistory(other, "Club", "club-1")).toThrow(other);
  });
});
