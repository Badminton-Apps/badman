import {
  Club,
  EventCompetition,
  EventTournament,
  Faq,
  Location,
  Player,
  RankingSystem,
  Team,
} from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { AuditService } from "../services";
import { ClubsResolver } from "./club/club.resolver";
import { EventCompetitionResolver } from "./event/competition/event.resolver";
import { EventTournamentResolver } from "./event/tournament/event.resolver";
import { FaqResolver } from "./faq/faq.resolver";
import { LocationResolver } from "./location/location.resolver";
import { PlayersResolver } from "./player/player.resolver";
import { RankingSystemResolver } from "./ranking/rankingSystem.resolver";
import { TeamsResolver } from "./team/team.resolver";

/**
 * Every hard delete writes a `RecordDeleted` audit entry in its own transaction (BAD-473).
 * The resolvers only use their Sequelize instance, logger and caches here, so each runs
 * against a stand-in `this`.
 */
describe("audit entries for deletes (BAD-473)", () => {
  const CLUB = "11111111-2222-4333-8444-555555555555";
  let transaction: { commit: jest.Mock; rollback: jest.Mock };
  let self: Record<string, unknown>;
  let audit: jest.SpyInstance;

  const admin = {
    id: "admin-1",
    hasAnyPermission: jest.fn().mockResolvedValue(true),
  } as unknown as Player;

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
    };
    audit = jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it("records a deleted club", async () => {
    const club = { id: CLUB, name: "Smash", clubId: 30001, destroy: jest.fn() } as unknown as Club;
    jest.spyOn(Club, "findByPk").mockResolvedValue(club);

    await ClubsResolver.prototype.removeClub.call(self, admin, CLUB);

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

    expect(audit).toHaveBeenCalledWith(
      ...deleted("Team", "team-1", { name: "Smash 1H", clubId: CLUB, season: 2026 })
    );
    expectRecordedBeforeCommit();
  });

  it("records each team of a club's season", async () => {
    jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB } as Club);
    jest.spyOn(Team, "findAll").mockResolvedValue([
      { id: "team-1", name: "Smash 1H", clubId: CLUB, season: 2026 },
      { id: "team-2", name: "Smash 2H", clubId: CLUB, season: 2026 },
    ] as unknown as Team[]);
    const destroy = jest.spyOn(Team, "destroy").mockResolvedValue(2);

    await TeamsResolver.prototype.deleteTeams.call(self, CLUB, 2026, admin);

    expect(destroy).toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      ...deleted("Team", "team-1", { name: "Smash 1H", clubId: CLUB, season: 2026 })
    );
    expect(audit).toHaveBeenCalledWith(
      ...deleted("Team", "team-2", { name: "Smash 2H", clubId: CLUB, season: 2026 })
    );
    expectRecordedBeforeCommit();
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
});
