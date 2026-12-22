import { GraphQLError } from "graphql";
import { ForeignKeyConstraintError } from "sequelize";
import { ErrorCode } from "./error-codes";
import { isHistoryRefusal, refuseWhenHasHistory } from "./has-history";

describe("refuseWhenHasHistory (BAD-472)", () => {
  // The shape Sequelize's Postgres dialect gives a foreign key violation: `index` is the
  // constraint name, `parent` the driver error.
  const fkError = (constraint: string, message: string) =>
    new ForeignKeyConstraintError({
      message,
      index: constraint,
      parent: Object.assign(new Error(message), { sql: "" }) as never,
    });

  const deleteRefused = (constraint: string, table = "Teams") =>
    fkError(
      constraint,
      `update or delete on table "${table}" violates foreign key constraint "${constraint}" on table "EncounterCompetitions"`
    );

  const errorOf = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      return err;
    }
    throw new Error("expected a throw");
  };

  it.each([
    "Teams_clubId_fkey",
    "EncounterCompetitions_homeTeamId_fkey",
    "EncounterCompetitions_awayTeamId_fkey",
  ])("turns a refused delete through %s into HAS_HISTORY with the details", (constraint) => {
    const err = errorOf(() =>
      refuseWhenHasHistory(deleteRefused(constraint), { entity: "Team", id: "team-1" })
    ) as GraphQLError;

    expect(err).toBeInstanceOf(GraphQLError);
    expect(err.extensions).toEqual({ code: ErrorCode.HAS_HISTORY, entity: "Team", id: "team-1" });
  });

  it("rethrows a refused delete through another key unchanged", () => {
    const other = deleteRefused("Entries_teamId_fkey");
    expect(isHistoryRefusal(other)).toBe(false);
    expect(errorOf(() => refuseWhenHasHistory(other, { entity: "Team", id: "team-1" }))).toBe(
      other
    );
  });

  it("rethrows an insert or update that points to a missing team, on the same key", () => {
    const insert = fkError(
      "EncounterCompetitions_homeTeamId_fkey",
      'insert or update on table "EncounterCompetitions" violates foreign key constraint "EncounterCompetitions_homeTeamId_fkey"'
    );
    expect(isHistoryRefusal(insert)).toBe(false);
    expect(errorOf(() => refuseWhenHasHistory(insert, { entity: "Team", id: "team-1" }))).toBe(
      insert
    );
  });

  it("rethrows any other error unchanged", () => {
    const other = new Error("boom");
    expect(isHistoryRefusal(other)).toBe(false);
    expect(errorOf(() => refuseWhenHasHistory(other, { entity: "Club", id: "club-1" }))).toBe(
      other
    );
  });
});
