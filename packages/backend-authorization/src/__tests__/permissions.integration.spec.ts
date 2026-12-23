import { connectIntegrationDb } from "@badman/backend-database";
import { QueryTypes } from "sequelize";
import { ALL_PERMISSIONS } from "../permissions";

/**
 * The catalog must match `security."Claims"` in the migrated dev database: a
 * constant without a claim is a check nobody can pass, a claim without a
 * constant cannot be checked. Gated by RUN_INTEGRATION_TESTS=1, local database only.
 */
const sequelize = connectIntegrationDb("Permission catalog integration test");
const describeOrSkip = sequelize ? describe : describe.skip;

describeOrSkip("permission catalog against the database", () => {
  afterAll(async () => {
    await sequelize?.close();
  });

  it("has exactly the claims in security.Claims", async () => {
    const rows = await sequelize!.query<{ name: string; type: string }>(
      `SELECT name, type FROM "security"."Claims"`,
      { type: QueryTypes.SELECT }
    );
    const inDatabase = rows.map((r) => `${r.type}:${r.name}`).sort();
    const inCatalog = ALL_PERMISSIONS.map((p) => `${p.type}:${p.name}`).sort();
    expect(inCatalog).toEqual(inDatabase);
  });
});
