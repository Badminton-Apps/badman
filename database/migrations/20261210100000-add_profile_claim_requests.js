"use strict";

/**
 * BAD-468: requests to link a login to a player profile whose email the login
 * could not prove (specs/041-s4-authorization-hygiene/data-model.md). An admin
 * approves or rejects them.
 *
 * The table is new and empty, so its indexes are built in the same transaction
 * (no CONCURRENTLY needed). The model declares the same indexes for sync() in
 * tests: packages/backend-database/src/models/personal/profile-claim-request.model.ts.
 */

const TABLE = { tableName: "ProfileClaimRequests", schema: "personal" };

module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        TABLE,
        {
          id: {
            type: Sequelize.UUID,
            primaryKey: true,
            allowNull: false,
            defaultValue: Sequelize.literal("uuid_generate_v4()"),
          },
          sub: { type: Sequelize.STRING, allowNull: false },
          playerId: {
            type: Sequelize.UUID,
            allowNull: true,
            references: { model: { tableName: "Players", schema: "public" }, key: "id" },
            onUpdate: "CASCADE",
            onDelete: "SET NULL",
          },
          email: { type: Sequelize.STRING, allowNull: true },
          emailVerified: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
          status: {
            type: Sequelize.ENUM("PENDING", "APPROVED", "REJECTED"),
            allowNull: false,
            defaultValue: "PENDING",
          },
          decidedById: {
            type: Sequelize.UUID,
            allowNull: true,
            references: { model: { tableName: "Players", schema: "public" }, key: "id" },
            onUpdate: "CASCADE",
            onDelete: "SET NULL",
          },
          decidedAt: { type: Sequelize.DATE, allowNull: true },
          createdAt: { type: Sequelize.DATE, allowNull: false },
          updatedAt: { type: Sequelize.DATE, allowNull: false },
        },
        { transaction }
      );

      // At most one pending request per login.
      await queryInterface.addIndex(TABLE, ["sub"], {
        name: "profile_claim_requests_pending_sub_unique",
        unique: true,
        where: { status: "PENDING" },
        transaction,
      });
      await queryInterface.addIndex(TABLE, ["playerId"], {
        name: "profile_claim_requests_player_id_idx",
        transaction,
      });
    });
  },

  down: async (queryInterface) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.dropTable(TABLE, { transaction });
      await queryInterface.sequelize.query(
        `DROP TYPE IF EXISTS personal."enum_ProfileClaimRequests_status"`,
        { transaction }
      );
    });
  },
};
