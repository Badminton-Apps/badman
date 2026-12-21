"use strict";

/**
 * BAD-403: the lowest division of a provincial competition has no fallers,
 * because there is no division below it (C320 art. 31§3; Badminton
 * Vlaanderen, S2-V11). New draws got the column default of one faller, so
 * their last team was marked as faller. From season 2026 (whose standings
 * decide the next enrollment), set the draws of the lowest provincial
 * division to no fallers and clear the faller flag of their standings.
 *
 * The lowest division is the highest level per competition and kind of team
 * (eventId, eventType), like `isLowestProvincialDivision` in the sync.
 *
 * down: back to one faller, the team in the last position. That was the
 * value of every affected draw when this migration was written; a number the
 * commission set in between is not restored.
 */

const LOWEST_PROVINCIAL_DRAWS = `
  SELECT d.id
  FROM event."DrawCompetitions" d
  JOIN event."SubEventCompetitions" se ON se.id = d."subeventId"
  JOIN event."EventCompetitions" e ON e.id = se."eventId"
  WHERE e.type = 'PROV'
    AND e.season >= 2026
    AND se.level = (
      SELECT MAX(other.level)
      FROM event."SubEventCompetitions" other
      WHERE other."eventId" = se."eventId" AND other."eventType" = se."eventType"
    )
`;

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  up: async (queryInterface) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(
        `UPDATE event."Standings" s
         SET faller = false
         FROM event."Entries" en
         WHERE en.id = s."entryId" AND en."drawId" IN (${LOWEST_PROVINCIAL_DRAWS})`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        `UPDATE event."DrawCompetitions" SET fallers = 0 WHERE id IN (${LOWEST_PROVINCIAL_DRAWS})`,
        { transaction }
      );
    });
  },

  down: async (queryInterface) => {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(
        `UPDATE event."DrawCompetitions" SET fallers = 1 WHERE id IN (${LOWEST_PROVINCIAL_DRAWS})`,
        { transaction }
      );
      await queryInterface.sequelize.query(
        `UPDATE event."Standings" s
         SET faller = COALESCE(s.position = s.size AND NOT s.riser, false)
         FROM event."Entries" en
         WHERE en.id = s."entryId" AND en."drawId" IN (${LOWEST_PROVINCIAL_DRAWS})`,
        { transaction }
      );
    });
  },
};
