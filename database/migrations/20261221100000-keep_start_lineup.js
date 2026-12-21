"use strict";

/**
 * BAD-494: keep each team's line-up as it was at the planned start, apart from the game
 * leader's changes after the start (C320 art. 75§3, 76§1), with the date whose ranking it was
 * checked against (for BAD-456).
 *
 * - startAssembly / startCaptainId: the line-up and captain at the start, copied by the first
 *   change after the start;
 * - changedAfterStartAt: when that first change was saved (null: unchanged since the start);
 * - rankingDate: the playing date the line-up was last checked against before the start.
 *
 * Nullable columns without a default, so adding them does not rewrite the table. Existing rows
 * are not backfilled: for an encounter already played the stored encounter date may no longer
 * be the date it started on. They get a ranking date on their next save before the start.
 * Declared on the Assembly model as well.
 */

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    return queryInterface.sequelize.transaction(async (t) => {
      await queryInterface.sequelize.query(
        `ALTER TABLE personal."Assemblies"
           ADD COLUMN IF NOT EXISTS "startAssembly" JSON,
           ADD COLUMN IF NOT EXISTS "startCaptainId" UUID,
           ADD COLUMN IF NOT EXISTS "changedAfterStartAt" TIMESTAMPTZ,
           ADD COLUMN IF NOT EXISTS "rankingDate" DATE`,
        { transaction: t }
      );
    });
  },

  async down(queryInterface) {
    return queryInterface.sequelize.transaction(async (t) => {
      await queryInterface.sequelize.query(
        `ALTER TABLE personal."Assemblies"
           DROP COLUMN IF EXISTS "rankingDate",
           DROP COLUMN IF EXISTS "changedAfterStartAt",
           DROP COLUMN IF EXISTS "startCaptainId",
           DROP COLUMN IF EXISTS "startAssembly"`,
        { transaction: t }
      );
    });
  },
};
