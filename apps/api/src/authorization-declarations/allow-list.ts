/**
 * Operations that existed before declared authorization (BAD-467) and have no
 * marker yet. They keep their inline checks until they are converted
 * (BAD-468 to BAD-474). The declaration test fails for any unmarked operation
 * that is not listed here, and for any listed one that has been marked or
 * removed, so this list only shrinks. Do not add new operations to it.
 */
export const UNMARKED_ALLOW_LIST: readonly string[] = [
  "apps/api/src/app/controllers/app.controller.ts#AppController.getPlanner",
  "packages/backend-graphql/src/resolvers/availability/availability.resolver.ts#AvailabilitysResolver.createAvailability",
  "packages/backend-graphql/src/resolvers/availability/availability.resolver.ts#AvailabilitysResolver.updateAvailability",
  "packages/backend-graphql/src/resolvers/club/club.resolver.ts#ClubsResolver.addPlayerToClub",
  "packages/backend-graphql/src/resolvers/club/club.resolver.ts#ClubsResolver.removeClub",
  "packages/backend-graphql/src/resolvers/club/club.resolver.ts#ClubsResolver.removePlayerFromClub",
  "packages/backend-graphql/src/resolvers/club/club.resolver.ts#ClubsResolver.updateClub",
  "packages/backend-graphql/src/resolvers/event/competition/assembly.resolver.ts#AssemblyResolver.createAssembly",
  "packages/backend-graphql/src/resolvers/event/competition/draw.resolver.ts#DrawCompetitionResolver.updateDrawCompetitions",
  "packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts#EncounterChangeCompetitionResolver.finalizeEncounterChange",
  "packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts#EncounterChangeCompetitionResolver.proposeEncounterChangeDates",
  "packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts#EncounterChangeCompetitionResolver.triageEncounterChange",
  "packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts#EncounterCompetitionResolver.adminChangeEncounterDate",
  "packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts#EncounterCompetitionResolver.generateEncounterGames",
  "packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts#EncounterCompetitionResolver.updateEncounterCompetition",
  "packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts#EncounterCompetitionResolver.updateGameLeader",
  "packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts#EncounterCompetitionResolver.updateTempTeamCaptain",
  "packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts#EnrollmentResolver.createEnrollment",
  "packages/backend-graphql/src/resolvers/event/competition/submit-enrollment.resolver.ts#SubmitEnrollmentResolver.submitEnrollment",
  "packages/backend-graphql/src/resolvers/event/entry.resolver.ts#EventEntryResolver.finishEventEntry",
  "packages/backend-graphql/src/resolvers/game/game.resolver.ts#GamesResolver.createGame",
  "packages/backend-graphql/src/resolvers/game/game.resolver.ts#GamesResolver.updateGame",
  "packages/backend-graphql/src/resolvers/location/location.resolver.ts#LocationResolver.createLocation",
  "packages/backend-graphql/src/resolvers/location/location.resolver.ts#LocationResolver.removeLocation",
  "packages/backend-graphql/src/resolvers/security/role.resolver.ts#RoleResolver.addPlayerToRole",
  "packages/backend-graphql/src/resolvers/security/role.resolver.ts#RoleResolver.createRole",
  "packages/backend-graphql/src/resolvers/security/role.resolver.ts#RoleResolver.deleteRole",
  "packages/backend-graphql/src/resolvers/security/role.resolver.ts#RoleResolver.removePlayerFromRole",
  "packages/backend-graphql/src/resolvers/security/role.resolver.ts#RoleResolver.updateRole",
  "packages/backend-graphql/src/resolvers/security/role.resolver.ts#RoleResolver.updateRolePlayers",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.addBasePlayerForSubEvent",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.addPlayerFromTeam",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.createTeam",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.createTeams",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.deleteTeam",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.deleteTeams",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.removeBasePlayerForSubEvent",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.removeLocationFromTeam",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.removePlayerFromTeam",
  "packages/backend-graphql/src/resolvers/team/team.resolver.ts#TeamsResolver.updatePlayerMetaForSubEvent",
];
