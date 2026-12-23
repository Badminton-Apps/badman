import {
  AuditService,
  Club,
  ClubPlayerMembership,
  EncounterCompetition,
  EventCompetition,
  EventEntry,
  EventTournament,
  Faq,
  Game,
  Location,
  Player,
  RankingGroup,
  RankingPlace,
  RankingPoint,
  RankingSystem,
  Team,
} from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { ClubsResolver } from "./club/club.resolver";
import { EventCompetitionResolver } from "./event/competition/event.resolver";
import { EventTournamentResolver } from "./event/tournament/event.resolver";
import { FaqResolver } from "./faq/faq.resolver";
import { LocationResolver } from "./location/location.resolver";
import { PlayersResolver } from "./player/player.resolver";
import { RankingPlaceResolver } from "./ranking/rankingPlace.resolver";
import { RankingGroupsResolver } from "./ranking/rankingSystemGroup.resolver";
import { RankingSystemResolver } from "./ranking/rankingSystem.resolver";
import { TeamsResolver } from "./team/team.resolver";

/**
 * Every delete writes a `RecordDeleted` audit entry in its own transaction (BAD-473). Clubs,
 * players, teams, locations and events are soft deleted since BAD-475: one update that sets
 * `deletedAt` and `deletedById`.
 * The resolvers only use their Sequelize instance, logger and caches here, so each runs
 * against a stand-in `this`.
 */
describe("audit entries for deletes (BAD-473)", () => {
  const CLUB = "11111111-2222-4333-8444-555555555555";
  let transaction: { commit: jest.Mock; rollback: jest.Mock };
  let self: Record<string, unknown>;
  let audit: jest.SpyInstance;
  let auditMany: jest.SpyInstance;

  const admin = {
    id: "admin-1",
    hasAnyPermission: jest.fn().mockResolvedValue(true),
  } as unknown as Player;

  /** The soft delete of BAD-475: one update, in the transaction, without hooks. */
  const expectSoftDeleted = (model: { update: unknown }, ids: string[]) =>
    expect(model.update).toHaveBeenCalledWith(
      { deletedAt: expect.any(Date), deletedById: "admin-1" },
      { where: { id: ids }, transaction, hooks: false }
    );

  const deleted = (entity: string, id: string | number, before: unknown) => [
    { action: LoggingAction.RecordDeleted, actorId: "admin-1", entity, id: String(id), before },
    transaction,
  ];

  /** Checks the entry is written before the commit. */
  const expectRecordedBeforeCommit = () => {
    expect(audit).toHaveBeenCalled();
    expect(audit.mock.invocationCallOrder[0]).toBeLessThan(
      transaction.commit.mock.invocationCallOrder[0]
    );
  };

  beforeEach(() => {
    transaction = { commit: jest.fn(), rollback: jest.fn() };
    self = {
      _sequelize: { transaction: jest.fn().mockResolvedValue(transaction) },
      logger: { error: jest.fn(), warn: jest.fn(), log: jest.fn(), debug: jest.fn() },
      rankingSystemService: { invalidate: jest.fn() },
      // deleteTeam(s) withdraws the entries of teams without encounters (BAD-475).
      _withdrawEntriesWithoutHistory: (
        TeamsResolver.prototype as unknown as Record<string, unknown>
      )["_withdrawEntriesWithoutHistory"],
    };
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([]);
    jest.spyOn(EventEntry, "findAll").mockResolvedValue([]);
    // Removing an event also hides its tree (BAD-506, tested in backend-database): no tree here.
    for (const model of [EventCompetition, EventTournament]) {
      jest.spyOn(model as typeof Club, "findAll").mockResolvedValue([]);
    }
    // removeClub needs a club without active teams.
    jest.spyOn(Team, "count").mockResolvedValue(0 as never);
    audit = jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
    for (const model of [Club, Player, Team, Location, EventCompetition, EventTournament]) {
      jest.spyOn(model as typeof Club, "update").mockResolvedValue([1] as never);
    }
    auditMany = jest.spyOn(AuditService, "recordMany").mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it("records a deleted club", async () => {
    const club = { id: CLUB, name: "Smash", clubId: 30001, destroy: jest.fn() } as unknown as Club;
    jest.spyOn(Club, "findByPk").mockResolvedValue(club);

    await ClubsResolver.prototype.removeClub.call(self, admin, CLUB);

    expectSoftDeleted(Club, [CLUB]);
    expect(club.destroy).not.toHaveBeenCalled();

    expect(audit).toHaveBeenCalledWith(...deleted("Club", CLUB, { name: "Smash", clubId: 30001 }));
    expectRecordedBeforeCommit();
  });

  it("records a deleted location", async () => {
    const location = {
      id: "loc-1",
      name: "Sporthal",
      clubId: CLUB,
      destroy: jest.fn(),
    } as unknown as Location;
    jest.spyOn(Location, "findByPk").mockResolvedValue(location);

    await LocationResolver.prototype.removeLocation.call(self, "loc-1", admin);

    expectSoftDeleted(Location, ["loc-1"]);

    expect(audit).toHaveBeenCalledWith(
      ...deleted("Location", "loc-1", { name: "Sporthal", clubId: CLUB })
    );
    expectRecordedBeforeCommit();
  });

  it("records a deleted team", async () => {
    const team = {
      id: "team-1",
      name: "Smash 1H",
      clubId: CLUB,
      season: 2026,
      destroy: jest.fn(),
    } as unknown as Team;
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);

    await TeamsResolver.prototype.deleteTeam.call(self, "team-1" as never, admin);

    expectSoftDeleted(Team, ["team-1"]);

    expect(audit).toHaveBeenCalledWith(
      ...deleted("Team", "team-1", { name: "Smash 1H", clubId: CLUB, season: 2026 })
    );
    expectRecordedBeforeCommit();
  });

  it("deletes a club's season by team id and records each team in one insert", async () => {
    jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB } as Club);
    jest.spyOn(Team, "findAll").mockResolvedValue([
      { id: "team-1", name: "Smash 1H", clubId: CLUB, season: 2026 },
      { id: "team-2", name: "Smash 2H", clubId: CLUB, season: 2026 },
    ] as unknown as Team[]);

    await TeamsResolver.prototype.deleteTeams.call(self, CLUB, 2026, admin);

    expectSoftDeleted(Team, ["team-1", "team-2"]);
    expect(auditMany).toHaveBeenCalledWith(
      [
        deleted("Team", "team-1", { name: "Smash 1H", clubId: CLUB, season: 2026 })[0],
        deleted("Team", "team-2", { name: "Smash 2H", clubId: CLUB, season: 2026 })[0],
      ],
      transaction
    );
    expect(auditMany.mock.invocationCallOrder[0]).toBeLessThan(
      transaction.commit.mock.invocationCallOrder[0]
    );
  });

  it("records a deleted player by member id only", async () => {
    const player = {
      id: "p-1",
      memberId: "50012345",
      firstName: "Some",
      lastName: "One",
      email: "someone@example.com",
      destroy: jest.fn(),
    } as unknown as Player;
    jest.spyOn(Player, "findByPk").mockResolvedValue(player);

    await PlayersResolver.prototype.removePlayer.call(self, admin, "p-1");

    expectSoftDeleted(Player, ["p-1"]);

    expect(audit).toHaveBeenCalledWith(...deleted("Player", "p-1", { memberId: "50012345" }));
    expectRecordedBeforeCommit();
  });

  it("records a deleted tournament", async () => {
    const event = {
      id: "t-1",
      name: "Open",
      getSubEventTournaments: jest.fn().mockResolvedValue([]),
      destroy: jest.fn(),
    } as unknown as EventTournament;
    jest.spyOn(EventTournament, "findByPk").mockResolvedValue(event);

    await EventTournamentResolver.prototype.removeEventTournament.call(self, admin, "t-1");

    // The sub-events, draws and games stay (BAD-475).
    expectSoftDeleted(EventTournament, ["t-1"]);
    expect(event.getSubEventTournaments).not.toHaveBeenCalled();

    expect(audit).toHaveBeenCalledWith(...deleted("EventTournament", "t-1", { name: "Open" }));
    expectRecordedBeforeCommit();
  });

  it("records a deleted competition", async () => {
    const event = {
      id: "c-1",
      name: "PBO",
      season: 2026,
      getSubEventCompetitions: jest.fn().mockResolvedValue([]),
      destroy: jest.fn(),
    } as unknown as EventCompetition;
    jest.spyOn(EventCompetition, "findByPk").mockResolvedValue(event);

    await EventCompetitionResolver.prototype.removeEventCompetition.call(self, admin, "c-1");

    // The sub-events, draws, encounters and games stay (BAD-475).
    expectSoftDeleted(EventCompetition, ["c-1"]);
    expect(event.getSubEventCompetitions).not.toHaveBeenCalled();

    expect(audit).toHaveBeenCalledWith(
      ...deleted("EventCompetition", "c-1", { name: "PBO", season: 2026 })
    );
    expectRecordedBeforeCommit();
  });

  it("records a deleted ranking system", async () => {
    const system = { id: "s-1", name: "BV", destroy: jest.fn() } as unknown as RankingSystem;
    jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(system);

    await RankingSystemResolver.prototype.removeRankingSystem.call(self, admin, "s-1");

    expect(audit).toHaveBeenCalledWith(...deleted("RankingSystem", "s-1", { name: "BV" }));
    expectRecordedBeforeCommit();
  });

  it("records a deleted FAQ", async () => {
    const faq = { id: "f-1", question: "How?", destroy: jest.fn() } as unknown as Faq;
    jest.spyOn(Faq, "findByPk").mockResolvedValue(faq);

    await FaqResolver.prototype.deleteFaq.call(self, admin, "f-1");

    expect(audit).toHaveBeenCalledWith(...deleted("Faq", "f-1", { question: "How?" }));
    expectRecordedBeforeCommit();
  });

  it("rolls the delete back when the entry cannot be written", async () => {
    const faq = { id: "f-1", question: "How?", destroy: jest.fn() } as unknown as Faq;
    jest.spyOn(Faq, "findByPk").mockResolvedValue(faq);
    audit.mockRejectedValue(new Error("log fail"));

    await expect(FaqResolver.prototype.deleteFaq.call(self, admin, "f-1")).rejects.toThrow(
      "log fail"
    );
    expect(transaction.commit).not.toHaveBeenCalled();
    expect(transaction.rollback).toHaveBeenCalled();
  });

  it("records a removed club membership", async () => {
    const membership = {
      id: "m-1",
      clubId: CLUB,
      playerId: "p-1",
      destroy: jest.fn(),
    } as unknown as ClubPlayerMembership;
    jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

    await ClubsResolver.prototype.removePlayerFromClub.call(self, admin, "m-1");

    expect(audit).toHaveBeenCalledWith(
      ...deleted("ClubPlayerMembership", "m-1", { clubId: CLUB, playerId: "p-1" })
    );
    expectRecordedBeforeCommit();
  });

  it("records a removed ranking place", async () => {
    const rankingDate = new Date("2026-06-10");
    const place = {
      id: "rp-1",
      playerId: "p-1",
      systemId: "s-1",
      rankingDate,
      destroy: jest.fn(),
    } as unknown as RankingPlace;
    jest.spyOn(RankingPlace, "findByPk").mockResolvedValue(place);

    await RankingPlaceResolver.prototype.removeRankingPlace.call(self, admin, "rp-1");

    expect(audit).toHaveBeenCalledWith(
      ...deleted("RankingPlace", "rp-1", { playerId: "p-1", systemId: "s-1", rankingDate })
    );
    expectRecordedBeforeCommit();
  });

  describe("ranking points removed for sub-events", () => {
    const group = {
      id: "g-1",
      getRankingSystems: jest.fn().mockResolvedValue([{ id: "s-1", name: "BV" }]),
    } as unknown as RankingGroup;
    const points = () =>
      deleted("RankingPoint", "g-1", { rankingGroupId: "g-1", subEventIds: ["se-1", "se-2"] });

    beforeEach(() => {
      jest.spyOn(Game, "findAll").mockResolvedValue([{ id: "game-1" }] as Game[]);
      jest.spyOn(RankingPoint, "destroy").mockResolvedValue(1);
    });

    it.each([
      ["tournament", EventTournamentResolver],
      ["competition", EventCompetitionResolver],
      ["ranking group", RankingGroupsResolver],
    ])("records one entry per call (%s)", async (_name, resolver) => {
      await resolver.prototype.removeGamePointsForSubEvents.call(
        self,
        group,
        ["se-1", "se-2"],
        transaction as never,
        "admin-1"
      );

      expect(audit).toHaveBeenCalledTimes(1);
      expect(audit).toHaveBeenCalledWith(...points());
    });
  });

  it("records sub-events unlinked from a ranking group", async () => {
    const dbGroup = {
      id: "g-1",
      removeSubEventCompetitions: jest.fn(),
      removeSubEventTournaments: jest.fn(),
    } as unknown as RankingGroup;
    jest.spyOn(RankingGroup, "findByPk").mockResolvedValue(dbGroup);
    Object.assign(self, {
      addGamePointsForSubEvents: jest.fn(),
      checkOfficialComp: jest.fn(),
      checkOfficialTournament: jest.fn(),
    });

    await RankingGroupsResolver.prototype.removeSubEventsToRankingGroup.call(
      self,
      admin,
      "g-1",
      ["c-1"],
      ["t-1"]
    );

    expect(audit).toHaveBeenCalledWith(
      ...deleted("RankingGroup", "g-1", {
        competitionSubEventIds: ["c-1"],
        tournamentSubEventIds: ["t-1"],
      })
    );
    expectRecordedBeforeCommit();
  });

  it("records a ranking group unlinked from a ranking system", async () => {
    const dbSystem = { id: "s-1", removeRankingGroup: jest.fn() } as unknown as RankingSystem;
    jest.spyOn(RankingSystem, "findByPk").mockResolvedValue(dbSystem);
    jest.spyOn(RankingGroup, "findByPk").mockResolvedValue({ id: "g-1" } as RankingGroup);

    await RankingSystemResolver.prototype.removeRankingGroupToRankingSystem.call(
      self,
      admin,
      "s-1",
      "g-1"
    );

    expect(audit).toHaveBeenCalledWith(
      ...deleted("RankingSystem", "s-1", { rankingGroupId: "g-1" })
    );
    expectRecordedBeforeCommit();
  });

  it("records a player removed from a team, in a transaction", async () => {
    const team = { id: "team-1", clubId: CLUB, removePlayer: jest.fn() } as unknown as Team;
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p-1" } as Player);

    await TeamsResolver.prototype.removePlayerFromTeam.call(self, "team-1", "p-1", admin);

    expect(team.removePlayer).toHaveBeenCalledWith({ id: "p-1" }, { transaction });
    expect(audit).toHaveBeenCalledWith(...deleted("Team", "team-1", { playerId: "p-1" }));
    expectRecordedBeforeCommit();
  });

  it("records the preferred location removed from a team", async () => {
    const team = {
      id: "team-1",
      clubId: CLUB,
      prefferedLocationId: "loc-1",
      setPrefferedLocation: jest.fn(),
    } as unknown as Team;
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(Location, "findByPk").mockResolvedValue({ id: "loc-1" } as Location);

    await TeamsResolver.prototype.removeLocationFromTeam.call(self, "team-1", "loc-1", admin);

    expect(team.setPrefferedLocation).toHaveBeenCalledWith(undefined, { transaction });
    expect(audit).toHaveBeenCalledWith(
      ...deleted("Team", "team-1", { prefferedLocationId: "loc-1" })
    );
    expectRecordedBeforeCommit();
  });
});
