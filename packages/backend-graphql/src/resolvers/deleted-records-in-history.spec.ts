import "reflect-metadata";
import * as db from "@badman/backend-database";
import {
  Club,
  ClubPlayerMembership,
  EventCompetition,
  EventEntry,
  EventTournament,
  Game,
  GamePlayerMembership,
  Location,
  Player,
  SubEventCompetition,
  SubEventTournament,
  Team,
} from "@badman/backend-database";
import { GameLinkType, SubEventTypeEnum } from "@badman/utils";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import {
  EncounterListLoaderService,
  EventCompetitionLoaderService,
  PlayerLoaderService,
  TeamLoaderService,
} from "../loaders";
import { ClubPlayerMembershipsResolver } from "./club/club-membership.resolver";
import { EventEntryResolver } from "./event/entry.resolver";
import { SubEventTournamentResolver } from "./event/tournament/subevent.resolver";
import { LocationResolver } from "./location/location.resolver";
import { TeamAssociationService } from "./team/team-association.service";
import { TeamsResolver } from "./team/team.resolver";

/**
 * A soft-deleted club, player, team, location or event stays part of the history that points to
 * it: its encounters, entries, games and memberships still show it (BAD-475, FR-023). Lists and
 * lookups by id or slug hide it; the relation reads below do not. A null on a non-null field
 * would fail the whole response, so each of those has its own case.
 */
describe("deleted records in history (BAD-475)", () => {
  let sequelize: Sequelize;
  let club: Club;
  let player: Player;
  let location: Location;
  let team: Team;
  let competition: EventCompetition;
  let tournament: EventTournament;

  const never = undefined as never;

  beforeAll(async () => {
    const models = Object.values(db).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });

    club = await Club.create({ name: "Smash", clubId: 30001 });
    player = await Player.create({ firstName: "Ann", lastName: "Smash", memberId: "50001" });
    location = await Location.create({ name: "Hall", clubId: club.id });
    team = await Team.create({
      clubId: club.id,
      season: 2026,
      teamNumber: 1,
      type: SubEventTypeEnum.MX,
      captainId: player.id,
      prefferedLocationId: location.id,
    });
    competition = await EventCompetition.create({ name: "League", season: 2026 });
    tournament = await EventTournament.create({ name: "Open", firstDay: new Date() });

    for (const record of [team, location, club, player, competition, tournament]) {
      await record.destroy();
    }
  });

  afterAll(() => sequelize.close());

  it("hides the deleted records from lookups by id", async () => {
    expect(await Team.findByPk(team.id)).toBeNull();
    expect(await Club.findByPk(club.id)).toBeNull();
    expect(await Player.findByPk(player.id)).toBeNull();
  });

  describe("non-null fields", () => {
    it("EventEntry.team shows a deleted team", async () => {
      const entry = await EventEntry.create({ teamId: team.id });
      const resolver = new EventEntryResolver(
        never,
        never,
        never,
        never,
        never,
        new TeamLoaderService(),
        never,
        never
      );

      expect((await resolver.team(entry))?.id).toBe(team.id);
    });

    it("Location.club shows a deleted club", async () => {
      const active = await Location.create({ name: "Other hall", clubId: club.id });

      expect((await new LocationResolver(never).club(active))?.id).toBe(club.id);
    });

    it("ClubPlayerMembership.club and .player show a deleted club and player", async () => {
      const membership = await ClubPlayerMembership.create({
        clubId: club.id,
        playerId: player.id,
        start: new Date("2025-07-01"),
      });
      const resolver = new ClubPlayerMembershipsResolver();

      expect((await resolver.club(membership))?.id).toBe(club.id);
      expect((await resolver.player(membership))?.id).toBe(player.id);
    });

    it("SubEventTournament.eventTournament shows a deleted tournament", async () => {
      const subEvent = await SubEventTournament.create({ name: "MX A", eventId: tournament.id });
      const resolver = new SubEventTournamentResolver(never, never, never, never);

      expect((await resolver.eventTournament(subEvent))?.id).toBe(tournament.id);
    });

    it("Team.locations shows a deleted location", async () => {
      const resolver = new TeamsResolver(never, never, new TeamAssociationService());

      expect((await resolver.locations(team))?.id).toBe(location.id);
    });
  });

  describe("nullable fields and loaders", () => {
    it("the team, player and competition loaders find deleted rows", async () => {
      expect((await new TeamLoaderService().load(team.id))?.id).toBe(team.id);
      expect((await new PlayerLoaderService().load(player.id))?.id).toBe(player.id);
      expect((await new EventCompetitionLoaderService().load(competition.id))?.id).toBe(
        competition.id
      );
    });

    it("SubEventCompetition.eventCompetition's loader finds a deleted competition", async () => {
      const subEvent = await SubEventCompetition.create({
        name: "1e",
        eventId: competition.id,
        eventType: SubEventTypeEnum.MX,
      });

      expect((await new EventCompetitionLoaderService().load(subEvent.eventId))?.id).toBe(
        competition.id
      );
    });

    it("Team.club and Team.captain show a deleted club and captain", async () => {
      const associations = new TeamAssociationService();

      expect((await associations.getClub(team))?.id).toBe(club.id);
      expect((await associations.getCaptain(team))?.id).toBe(player.id);
    });

    it("EventEntry.players shows a deleted player", async () => {
      const entry = await EventEntry.create({ player1Id: player.id });

      const resolver = new EventEntryResolver(
        never,
        never,
        never,
        never,
        never,
        never,
        never,
        never
      );
      expect((await resolver.players(entry)).map((p) => p?.id)).toEqual([player.id]);
    });

    it("a game's players and an encounter's location include deleted ones", async () => {
      const game = await Game.create({ linkType: GameLinkType.COMPETITION });
      await GamePlayerMembership.create({ gameId: game.id, playerId: player.id, team: 1 });
      const loader = new EncounterListLoaderService();

      expect((await loader.gamePlayers(game.id)).map(({ player: p }) => p.id)).toEqual([player.id]);
      expect((await loader.location(location.id))?.id).toBe(location.id);
    });
  });
});
