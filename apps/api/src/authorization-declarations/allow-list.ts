/**
 * Operations that existed before declared authorization (BAD-467) and have no
 * marker yet. They keep their inline checks until they are converted
 * (BAD-468 to BAD-474). The declaration test fails for any unmarked operation
 * that is not listed here, and for any listed one that has been marked or
 * removed, so this list only shrinks. Do not add new operations to it.
 */
export const UNMARKED_ALLOW_LIST: readonly string[] = [
  "apps/api/src/app/controllers/app.controller.ts#AppController.getPlanner",
  "packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts#EncounterChangeCompetitionResolver.finalizeEncounterChange",
  "packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts#EncounterChangeCompetitionResolver.proposeEncounterChangeDates",
  "packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts#EncounterChangeCompetitionResolver.triageEncounterChange",
  "packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts#EnrollmentResolver.createEnrollment",
  "packages/backend-graphql/src/resolvers/game/game.resolver.ts#GamesResolver.createGame",
  "packages/backend-graphql/src/resolvers/game/game.resolver.ts#GamesResolver.updateGame",
];
