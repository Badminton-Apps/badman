"use strict";

const { randomUUID } = require("crypto");

/**
 * Removes the club-scoped `add:player` claim (BAD-370).
 *
 * Through a role the claim becomes `<linkId>_add:player`, and nothing in the
 * backend or frontend checks that permission: `createPlayer` and the frontend only
 * check the plain `add:player`. Player data and levels are Badminton Vlaanderen's
 * job, so club admins don't get to create players and the claim is removed instead
 * of wired up.
 *
 * - Matched on (name, category, type), never on id: long-lived databases have
 *   hand-inserted rows with their own ids. The global `add:player` claim
 *   (category `player`) is a different row and stays.
 * - A claim given directly to a player keeps its bare name, so a direct holder of
 *   this claim does have `add:player`. Those players get the global claim first,
 *   so nobody loses access.
 * - Then the claim is deleted with its role and player assignments. The role
 *   assignments granted nothing.
 *
 * down() puts the claim row back (with a new id). It cannot restore the deleted
 * assignments or take back the global claim from the direct holders.
 */
const CLAIM = { name: "add:player", category: "club", type: "club", description: "Adds player to club" };

const MEMBERSHIP_TABLES = ['security."RoleClaimMemberships"', 'security."PlayerClaimMemberships"'];

async function claimIds(queryInterface, transaction) {
  const rows = await queryInterface.sequelize.query(
    `SELECT id FROM security."Claims" WHERE name = :name AND category = :category AND type = :type`,
    { replacements: CLAIM, type: queryInterface.sequelize.QueryTypes.SELECT, transaction }
  );
  return rows.map((r) => r.id);
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  up: (queryInterface) => {
    return queryInterface.sequelize.transaction(async (t) => {
      const ids = await claimIds(queryInterface, t);
      if (ids.length === 0) return;

      const [globalClaim] = await queryInterface.sequelize.query(
        `SELECT id FROM security."Claims" WHERE name = 'add:player' AND type = 'global' LIMIT 1`,
        { type: queryInterface.sequelize.QueryTypes.SELECT, transaction: t }
      );
      if (globalClaim) {
        await queryInterface.sequelize.query(
          `INSERT INTO security."PlayerClaimMemberships" ("playerId", "claimId", "createdAt", "updatedAt")
           SELECT "playerId", :globalId, NOW(), NOW()
           FROM security."PlayerClaimMemberships" WHERE "claimId" IN (:ids)
           ON CONFLICT DO NOTHING`,
          { replacements: { globalId: globalClaim.id, ids }, transaction: t }
        );
      }

      for (const table of MEMBERSHIP_TABLES) {
        await queryInterface.sequelize.query(`DELETE FROM ${table} WHERE "claimId" IN (:ids)`, {
          replacements: { ids },
          transaction: t,
        });
      }
      await queryInterface.sequelize.query(`DELETE FROM security."Claims" WHERE id IN (:ids)`, {
        replacements: { ids },
        transaction: t,
      });
    });
  },

  down: (queryInterface) => {
    return queryInterface.sequelize.transaction(async (t) => {
      const existing = await claimIds(queryInterface, t);
      if (existing.length > 0) return;

      await queryInterface.bulkInsert(
        { tableName: "Claims", schema: "security" },
        [{ id: randomUUID(), ...CLAIM, createdAt: new Date(), updatedAt: new Date() }],
        { transaction: t }
      );
    });
  },
};
