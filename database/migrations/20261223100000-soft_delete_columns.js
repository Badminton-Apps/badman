"use strict";

/**
 * BAD-475 (T059): soft delete for clubs, players, teams, locations, competition events and
 * tournament events. "deletedAt" marks a record as deleted (Sequelize paranoid models);
 * "deletedById" keeps the player who deleted it. No foreign key on "deletedById": like the
 * actor id in an audit entry, it stays when that player is removed.
 *
 * Adding a nullable column without a default only changes the catalog, so this is quick on
 * the production tables. The partial unique indexes are in the next migration, which cannot
 * run in a transaction.
 */

const TABLES = [
  { schema: "public", tableName: "Clubs" },
  { schema: "public", tableName: "Players" },
  { schema: "public", tableName: "Teams" },
  { schema: "event", tableName: "Locations" },
  { schema: "event", tableName: "EventCompetitions" },
  { schema: "event", tableName: "EventTournaments" },
];

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const table of TABLES) {
        await queryInterface.addColumn(
          table,
          "deletedAt",
          { type: Sequelize.DATE, allowNull: true },
          { transaction }
        );
        await queryInterface.addColumn(
          table,
          "deletedById",
          { type: Sequelize.UUID, allowNull: true },
          { transaction }
        );
      }
    });
  },

  down: async (queryInterface) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      for (const table of TABLES) {
        await queryInterface.removeColumn(table, "deletedById", { transaction });
        await queryInterface.removeColumn(table, "deletedAt", { transaction });
      }
    });
  },
};
