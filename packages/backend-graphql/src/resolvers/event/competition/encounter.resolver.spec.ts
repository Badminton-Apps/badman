import { Test, TestingModule } from "@nestjs/testing";
import {
  DrawCompetition,
  EncounterChange,
  EncounterChangeDate,
  EncounterCompetition,
  Logging,
  Player,
  Team,
} from "@badman/backend-database";
import { getQueueToken } from "@nestjs/bull";
import { Op, QueryTypes } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { EncounterCompetitionResolver } from "./encounter.resolver";
import { DrawCompetitionLoaderService } from "../../../loaders/draw-competition-loader.service";
import { TeamLoaderService } from "../../../loaders/team-loader.service";
import { EncounterValidationService } from "@badman/backend-change-encounter";
import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { NotificationService } from "@badman/backend-notifications";
import { Sync, SyncQueue } from "@badman/backend-queue";
import { EncounterChangeService } from "./encounter-change.service";
import {
  ChangeEncounterDateStatus,
  ChangeEncounterParty,
  EncounterChangeViewState,
} from "@badman/utils";
import { BadRequestException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import { GraphQLError } from "graphql";
import { ErrorCode } from "../../../utils/error-codes";

const makeModule = async (sequelizeMock: Partial<Sequelize>) => {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      EncounterCompetitionResolver,
      {
        provide: getQueueToken(SyncQueue),
        useValue: { add: jest.fn() },
      },
      {
        provide: Sequelize,
        useValue: { transaction: jest.fn(), ...sequelizeMock },
      },
      { provide: PointsService, useValue: {} },
      { provide: EncounterValidationService, useValue: {} },
      { provide: EncounterGamesGenerationService, useValue: {} },
      { provide: RankingSystemService, useValue: {} },
      { provide: TeamLoaderService, useValue: { load: jest.fn() } },
      { provide: DrawCompetitionLoaderService, useValue: { load: jest.fn() } },
      { provide: NotificationService, useValue: {} },
      { provide: EncounterChangeService, useValue: {} },
    ],
  }).compile();
  return module;
};

const makePlayer = (id: string | undefined) =>
  ({ id, hasAnyPermission: jest.fn().mockReturnValue(false) }) as unknown as Player;

const makeEncounterModel = (id: string) =>
  ({ id, date: new Date("2025-01-01") }) as unknown as EncounterCompetition;

describe("EncounterCompetitionResolver — DataLoader field resolvers", () => {
  let resolver: EncounterCompetitionResolver;
  let teamLoaderService: TeamLoaderService;
  let drawLoaderService: DrawCompetitionLoaderService;
  let syncQueue: { add: jest.Mock; getJob: jest.Mock };
  let notificationService: { notifyEncounterChangeFinished: jest.Mock };
  let encounterChangeService: { resolveProposalsForAdminChange: jest.Mock };

  const makeEncounter = (overrides: Partial<EncounterCompetition> = {}) =>
    ({
      id: "enc-uuid",
      homeTeamId: "home-team-uuid",
      awayTeamId: "away-team-uuid",
      drawId: "draw-uuid",
      ...overrides,
    }) as unknown as EncounterCompetition;

  beforeEach(async () => {
    syncQueue = { add: jest.fn(), getJob: jest.fn().mockResolvedValue(null) };
    notificationService = { notifyEncounterChangeFinished: jest.fn() };
    encounterChangeService = {
      resolveProposalsForAdminChange: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EncounterCompetitionResolver,
        {
          provide: getQueueToken(SyncQueue),
          useValue: syncQueue,
        },
        {
          provide: Sequelize,
          useValue: {
            transaction: jest.fn().mockResolvedValue({
              commit: jest.fn().mockResolvedValue(undefined),
              rollback: jest.fn().mockResolvedValue(undefined),
            }),
          },
        },
        {
          provide: PointsService,
          useValue: {},
        },
        {
          provide: EncounterValidationService,
          useValue: {},
        },
        {
          provide: EncounterGamesGenerationService,
          useValue: {},
        },
        {
          provide: RankingSystemService,
          useValue: {},
        },
        {
          provide: TeamLoaderService,
          useValue: { load: jest.fn() },
        },
        {
          provide: DrawCompetitionLoaderService,
          useValue: { load: jest.fn() },
        },
        {
          provide: NotificationService,
          useValue: notificationService,
        },
        {
          provide: EncounterChangeService,
          useValue: encounterChangeService,
        },
      ],
    }).compile();

    resolver = module.get<EncounterCompetitionResolver>(EncounterCompetitionResolver);
    teamLoaderService = module.get<TeamLoaderService>(TeamLoaderService);
    drawLoaderService = module.get<DrawCompetitionLoaderService>(DrawCompetitionLoaderService);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("home field resolver", () => {
    it("calls teamLoader.load with encounter.homeTeamId", async () => {
      const encounter = makeEncounter({ homeTeamId: "home-team-uuid" });
      const fakeTeam = { id: "home-team-uuid" } as unknown as Team;
      jest.spyOn(teamLoaderService, "load").mockResolvedValue(fakeTeam);

      const result = await resolver.home(encounter);

      expect(teamLoaderService.load).toHaveBeenCalledWith("home-team-uuid");
      expect(result).toBe(fakeTeam);
    });

    it("returns null when homeTeamId is null", async () => {
      const encounter = makeEncounter({ homeTeamId: undefined });
      jest.spyOn(teamLoaderService, "load").mockResolvedValue(null);

      const result = await resolver.home(encounter);

      expect(teamLoaderService.load).toHaveBeenCalledWith(undefined);
      expect(result).toBeNull();
    });

    it("returns null when loader throws", async () => {
      const encounter = makeEncounter();
      jest.spyOn(teamLoaderService, "load").mockRejectedValue(new Error("DB error"));

      const result = await resolver.home(encounter);

      expect(result).toBeNull();
    });
  });

  describe("away field resolver", () => {
    it("calls teamLoader.load with encounter.awayTeamId", async () => {
      const encounter = makeEncounter({ awayTeamId: "away-team-uuid" });
      const fakeTeam = { id: "away-team-uuid" } as unknown as Team;
      jest.spyOn(teamLoaderService, "load").mockResolvedValue(fakeTeam);

      const result = await resolver.away(encounter);

      expect(teamLoaderService.load).toHaveBeenCalledWith("away-team-uuid");
      expect(result).toBe(fakeTeam);
    });

    it("returns null when awayTeamId is null", async () => {
      const encounter = makeEncounter({ awayTeamId: undefined });
      jest.spyOn(teamLoaderService, "load").mockResolvedValue(null);

      const result = await resolver.away(encounter);

      expect(teamLoaderService.load).toHaveBeenCalledWith(undefined);
      expect(result).toBeNull();
    });

    it("returns null when loader throws", async () => {
      const encounter = makeEncounter();
      jest.spyOn(teamLoaderService, "load").mockRejectedValue(new Error("DB error"));

      const result = await resolver.away(encounter);

      expect(result).toBeNull();
    });
  });

  describe("drawCompetition field resolver", () => {
    it("calls drawLoader.load with encounter.drawId", async () => {
      const encounter = makeEncounter({ drawId: "draw-uuid" });
      const fakeDraw = { id: "draw-uuid" } as unknown as DrawCompetition;
      jest.spyOn(drawLoaderService, "load").mockResolvedValue(fakeDraw);

      const result = await resolver.drawCompetition(encounter);

      expect(drawLoaderService.load).toHaveBeenCalledWith("draw-uuid");
      expect(result).toBe(fakeDraw);
    });

    it("returns null when drawId is null", async () => {
      const encounter = makeEncounter({ drawId: undefined });
      jest.spyOn(drawLoaderService, "load").mockResolvedValue(null);

      const result = await resolver.drawCompetition(encounter);

      expect(drawLoaderService.load).toHaveBeenCalledWith(undefined);
      expect(result).toBeNull();
    });

    it("returns null when loader throws", async () => {
      const encounter = makeEncounter();
      jest.spyOn(drawLoaderService, "load").mockRejectedValue(new Error("DB error"));

      const result = await resolver.drawCompetition(encounter);

      expect(result).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // T017: changeStatus ResolveField
  // ---------------------------------------------------------------------------
  describe("changeStatus field resolver", () => {
    const homeTeam = { id: "home-team-uuid", clubId: "home-club-uuid" } as unknown as Team;

    const buildUser = (isHome: boolean) =>
      ({
        id: "user-uuid",
        hasAnyPermission: jest.fn().mockResolvedValue(isHome),
      }) as unknown as Player;

    const makeChange = (
      lastActionBy: ChangeEncounterParty,
      dates: Partial<EncounterChangeDate>[]
    ) =>
      ({
        lastActionBy,
        dates: dates as EncounterChangeDate[],
      }) as unknown as EncounterChange;

    const makeDate = (status: ChangeEncounterDateStatus | null) =>
      ({ status }) as unknown as EncounterChangeDate;

    const makeEncounterWithChange = (change: EncounterChange | null) => {
      jest.spyOn(EncounterChange, "findOne").mockResolvedValue(change);
      return {
        id: "enc-uuid",
        homeTeamId: "home-team-uuid",
      } as unknown as EncounterCompetition;
    };

    beforeEach(() => {
      jest.spyOn(teamLoaderService, "load").mockResolvedValue(homeTeam);
    });

    it("returns null when no EncounterChange exists", async () => {
      const encounter = makeEncounterWithChange(null);
      expect(await resolver.changeStatus(encounter, buildUser(true))).toBeNull();
    });

    it("returns MOVED when any date has ACCEPTED status", async () => {
      const change = makeChange(ChangeEncounterParty.AWAY, [
        makeDate(ChangeEncounterDateStatus.ACCEPTED),
        makeDate(ChangeEncounterDateStatus.RESOLVED),
      ]);
      const encounter = makeEncounterWithChange(change);
      expect(await resolver.changeStatus(encounter, buildUser(true))).toBe(
        EncounterChangeViewState.MOVED
      );
    });

    it("returns PROPOSAL_SENT when live dates exist and lastActionBy === viewer (HOME)", async () => {
      const change = makeChange(ChangeEncounterParty.HOME, [
        makeDate(ChangeEncounterDateStatus.PENDING),
      ]);
      const encounter = makeEncounterWithChange(change);
      expect(await resolver.changeStatus(encounter, buildUser(true))).toBe(
        EncounterChangeViewState.PROPOSAL_SENT
      );
    });

    it("returns ACTION_REQUIRED when live dates exist and lastActionBy !== viewer (HOME viewing, AWAY acted last)", async () => {
      const change = makeChange(ChangeEncounterParty.AWAY, [
        makeDate(ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED),
      ]);
      const encounter = makeEncounterWithChange(change);
      expect(await resolver.changeStatus(encounter, buildUser(true))).toBe(
        EncounterChangeViewState.ACTION_REQUIRED
      );
    });

    it("returns ACTION_REQUIRED when no live dates and lastActionBy === viewer (viewer rejected, owes new dates)", async () => {
      const change = makeChange(ChangeEncounterParty.HOME, [
        makeDate(ChangeEncounterDateStatus.REJECTED),
      ]);
      const encounter = makeEncounterWithChange(change);
      expect(await resolver.changeStatus(encounter, buildUser(true))).toBe(
        EncounterChangeViewState.ACTION_REQUIRED
      );
    });

    it("returns REJECTED_WAITING when no live dates and lastActionBy !== viewer (other party rejected)", async () => {
      const change = makeChange(ChangeEncounterParty.AWAY, [
        makeDate(ChangeEncounterDateStatus.REJECTED),
      ]);
      const encounter = makeEncounterWithChange(change);
      expect(await resolver.changeStatus(encounter, buildUser(true))).toBe(
        EncounterChangeViewState.REJECTED_WAITING
      );
    });

    it("returns null for user with no club permission (non-participant)", async () => {
      const anonUser = buildUser(false);
      const change = makeChange(ChangeEncounterParty.AWAY, [
        makeDate(ChangeEncounterDateStatus.PENDING),
      ]);
      const encounter = makeEncounterWithChange(change);
      expect(await resolver.changeStatus(encounter, anonUser)).toBeNull();
    });

    it("returns MOVED for admin user (change-any:encounter) when a date is ACCEPTED", async () => {
      const adminUser = {
        id: "admin-uuid",
        hasAnyPermission: jest.fn().mockResolvedValue(true),
      } as unknown as Player;
      const change = makeChange(ChangeEncounterParty.HOME, [
        makeDate(ChangeEncounterDateStatus.ACCEPTED),
        makeDate(ChangeEncounterDateStatus.RESOLVED),
      ]);
      const encounter = makeEncounterWithChange(change);
      expect(await resolver.changeStatus(encounter, adminUser)).toBe(
        EncounterChangeViewState.MOVED
      );
    });

    it("skips historical dates (null status) when deriving state", async () => {
      const change = makeChange(ChangeEncounterParty.HOME, [
        makeDate(null),
        makeDate(ChangeEncounterDateStatus.PENDING),
      ]);
      const encounter = makeEncounterWithChange(change);
      // Only the PENDING date counts; HOME acted last, viewer is HOME → PROPOSAL_SENT
      expect(await resolver.changeStatus(encounter, buildUser(true))).toBe(
        EncounterChangeViewState.PROPOSAL_SENT
      );
    });
  });

  describe("home + away batching via shared TeamLoaderService", () => {
    it("uses the same teamLoader instance for both home and away calls", async () => {
      const homeEncounter = makeEncounter({ homeTeamId: "team-1" });
      const awayEncounter = makeEncounter({ awayTeamId: "team-2" });
      const teamA = { id: "team-1" } as unknown as Team;
      const teamB = { id: "team-2" } as unknown as Team;

      const loadSpy = jest
        .spyOn(teamLoaderService, "load")
        .mockImplementation(async (id) => (id === "team-1" ? teamA : teamB));

      const [homeResult, awayResult] = await Promise.all([
        resolver.home(homeEncounter),
        resolver.away(awayEncounter),
      ]);

      expect(loadSpy).toHaveBeenCalledTimes(2);
      expect(loadSpy).toHaveBeenCalledWith("team-1");
      expect(loadSpy).toHaveBeenCalledWith("team-2");
      expect(homeResult).toBe(teamA);
      expect(awayResult).toBe(teamB);
    });
  });

  // ---------------------------------------------------------------------------
  // adminChangeEncounterDate mutation
  // ---------------------------------------------------------------------------
  describe("adminChangeEncounterDate", () => {
    const adminUser = {
      id: "admin-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(true),
    } as unknown as Player;

    const unauthorizedUser = {
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(false),
    } as unknown as Player;

    const newDate = new Date("2025-11-15T13:00:00Z");

    function makeDbEncounter(overrides: Partial<EncounterCompetition> = {}) {
      return {
        id: "enc-uuid",
        locationId: "loc-uuid",
        originalDate: new Date("2025-10-05T12:00:00Z"),
        update: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      } as unknown as EncounterCompetition;
    }

    it("throws NotFoundException when encounter does not exist", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);

      await expect(
        resolver.adminChangeEncounterDate(adminUser, "missing-id", newDate, undefined, true, false)
      ).rejects.toThrow(NotFoundException);
    });

    it("throws UnauthorizedException when user lacks change-any:encounter", async () => {
      const encounter = makeDbEncounter();
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

      await expect(
        resolver.adminChangeEncounterDate(
          unauthorizedUser,
          "enc-uuid",
          newDate,
          undefined,
          true,
          false
        )
      ).rejects.toThrow(UnauthorizedException);
    });

    it("updateBadman=true: updates date, resolves proposals, creates Logging entry, commits, notifies and returns encounter", async () => {
      const encounter = makeDbEncounter();
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
      const loggingCreate = jest.spyOn(Logging, "create").mockResolvedValue(undefined as never);

      const result = await resolver.adminChangeEncounterDate(
        adminUser,
        "enc-uuid",
        newDate,
        undefined,
        true,
        false
      );

      expect(result).toBe(encounter);
      expect(encounter.update).toHaveBeenCalledWith({ date: newDate }, expect.any(Object));
      expect(encounterChangeService.resolveProposalsForAdminChange).toHaveBeenCalledWith(
        "enc-uuid",
        newDate,
        "loc-uuid", // falls back to encounter.locationId
        expect.any(Object) // transaction
      );
      expect(loggingCreate).toHaveBeenCalledWith(
        expect.objectContaining({ meta: expect.objectContaining({ date: newDate }) }),
        expect.any(Object)
      );
      expect(notificationService.notifyEncounterChangeFinished).toHaveBeenCalledWith(
        encounter,
        false // location not changed
      );
    });

    it("updateBadman=true with new locationId: updates location and flags locationChanged=true", async () => {
      const encounter = makeDbEncounter({ locationId: "old-loc" });
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
      jest.spyOn(Logging, "create").mockResolvedValue(undefined as never);

      await resolver.adminChangeEncounterDate(
        adminUser,
        "enc-uuid",
        newDate,
        "new-loc",
        true,
        false
      );

      expect(encounter.update).toHaveBeenCalledWith(
        { date: newDate, locationId: "new-loc" },
        expect.any(Object)
      );
      expect(notificationService.notifyEncounterChangeFinished).toHaveBeenCalledWith(
        encounter,
        true // location changed
      );
    });

    it("updateBadman=false: skips DB update and notifications", async () => {
      const encounter = makeDbEncounter();
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
      const loggingCreate = jest.spyOn(Logging, "create").mockResolvedValue(undefined as never);

      await resolver.adminChangeEncounterDate(
        adminUser,
        "enc-uuid",
        newDate,
        undefined,
        false,
        false
      );

      expect(encounter.update).not.toHaveBeenCalled();
      expect(loggingCreate).not.toHaveBeenCalled();
      expect(notificationService.notifyEncounterChangeFinished).not.toHaveBeenCalled();
    });

    it("updateVisual=true: queues Sync.ChangeDate job", async () => {
      const encounter = makeDbEncounter();
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

      await resolver.adminChangeEncounterDate(
        adminUser,
        "enc-uuid",
        newDate,
        undefined,
        false,
        true
      );

      expect(syncQueue.add).toHaveBeenCalledWith(
        Sync.ChangeDate,
        { encounterId: "enc-uuid" },
        expect.any(Object)
      );
    });

    it("updateVisual=false: does not queue any sync job", async () => {
      const encounter = makeDbEncounter();
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
      jest.spyOn(Logging, "create").mockResolvedValue(undefined as never);

      await resolver.adminChangeEncounterDate(
        adminUser,
        "enc-uuid",
        newDate,
        undefined,
        true,
        false
      );

      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("rolls back transaction on DB error", async () => {
      const encounter = makeDbEncounter();
      encounter.update = jest.fn().mockRejectedValue(new Error("DB failure"));
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

      const sequelize = resolver["_sequelize"] as unknown as {
        transaction: jest.Mock;
      };
      const tx = { commit: jest.fn(), rollback: jest.fn() };
      sequelize.transaction.mockResolvedValue(tx);

      await expect(
        resolver.adminChangeEncounterDate(adminUser, "enc-uuid", newDate, undefined, true, false)
      ).rejects.toThrow("DB failure");

      expect(tx.rollback).toHaveBeenCalled();
      expect(tx.commit).not.toHaveBeenCalled();
    });
  });

  describe("encounter staff authorization", () => {
    const buildUser = (id: string | undefined, allowed = false) =>
      ({ id, hasAnyPermission: jest.fn().mockResolvedValue(allowed) }) as unknown as Player;

    const makeDbEncounter = (overrides: Partial<EncounterCompetition> = {}) =>
      ({
        id: "enc-uuid",
        gameLeaderId: "leader-uuid",
        tempHomeCaptainId: "temp-home-uuid",
        tempAwayCaptainId: "temp-away-uuid",
        home: { clubId: "home-club", captainId: "home-captain-uuid" },
        away: { clubId: "away-club", captainId: "away-captain-uuid" },
        update: jest.fn().mockResolvedValue(undefined),
        ...overrides,
      }) as unknown as EncounterCompetition;

    const transaction = () =>
      (resolver["_sequelize"] as unknown as { transaction: jest.Mock }).transaction.mock.results[0]
        .value as Promise<{ commit: jest.Mock; rollback: jest.Mock }>;

    describe("updateGameLeader", () => {
      const call = (user: Player) => resolver.updateGameLeader(user, "enc-uuid", "new-leader-uuid");

      it("throws NotFoundException when encounter does not exist", async () => {
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);
        await expect(call(buildUser("admin-uuid", true))).rejects.toThrow(NotFoundException);
      });

      it.each([
        ["a stranger", "stranger-uuid"],
        ["the away captain", "away-captain-uuid"],
        ["the away temporary captain", "temp-away-uuid"],
        ["an anonymous caller", undefined],
      ])("rejects %s without a home-side permission", async (_role, userId) => {
        const encounter = makeDbEncounter();
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        const user = buildUser(userId);

        await expect(call(user)).rejects.toThrow(UnauthorizedException);

        expect(user.hasAnyPermission).toHaveBeenCalledWith([
          "change-any:encounter",
          "home-club_enter:results",
        ]);
        expect(encounter.update).not.toHaveBeenCalled();
        const tx = await transaction();
        expect(tx.rollback).toHaveBeenCalled();
        expect(tx.commit).not.toHaveBeenCalled();
      });

      it("allows a user with a home-side permission", async () => {
        const encounter = makeDbEncounter();
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

        await expect(call(buildUser("club-admin-uuid", true))).resolves.toBe(true);

        expect(encounter.update).toHaveBeenCalledWith(
          { gameLeaderId: "new-leader-uuid" },
          expect.any(Object)
        );
        expect((await transaction()).commit).toHaveBeenCalled();
      });

      it.each([
        ["the game leader", "leader-uuid"],
        ["the home captain", "home-captain-uuid"],
        ["the home temporary captain", "temp-home-uuid"],
      ])("allows %s without any permission", async (_role, userId) => {
        const encounter = makeDbEncounter();
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        const user = buildUser(userId);

        await expect(call(user)).resolves.toBe(true);
        expect(user.hasAnyPermission).not.toHaveBeenCalled();
      });
    });

    describe("updateTempTeamCaptain", () => {
      it("throws NotFoundException when encounter does not exist", async () => {
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);
        await expect(
          resolver.updateTempTeamCaptain(buildUser("admin-uuid", true), "enc-uuid", {
            tempHomeCaptainId: "x",
          })
        ).rejects.toThrow(NotFoundException);
      });

      it("rejects input that sets neither side", async () => {
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(makeDbEncounter());
        await expect(
          resolver.updateTempTeamCaptain(buildUser("admin-uuid", true), "enc-uuid", {})
        ).rejects.toThrow(BadRequestException);
      });

      it.each([
        ["a stranger", "stranger-uuid", { tempHomeCaptainId: "x" }, "home-club"],
        ["an anonymous caller", undefined, { tempAwayCaptainId: "x" }, "away-club"],
        // Without side scoping, a captain could make themselves the other side's temp captain
        // and then edit that team's assembly.
        [
          "the home captain on the away side",
          "home-captain-uuid",
          { tempAwayCaptainId: "home-captain-uuid" },
          "away-club",
        ],
        [
          "the away temporary captain on the home side",
          "temp-away-uuid",
          { tempHomeCaptainId: "x" },
          "home-club",
        ],
      ])("rejects %s, without updating", async (_role, userId, data, clubId) => {
        const encounter = makeDbEncounter();
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        const user = buildUser(userId);

        await expect(resolver.updateTempTeamCaptain(user, "enc-uuid", data)).rejects.toThrow(
          UnauthorizedException
        );

        expect(user.hasAnyPermission).toHaveBeenCalledWith([
          "change-any:encounter",
          `${clubId}_enter:results`,
        ]);
        expect(encounter.update).not.toHaveBeenCalled();
        expect((await transaction()).rollback).toHaveBeenCalled();
      });

      it("rejects when only one of two requested sides is allowed", async () => {
        const encounter = makeDbEncounter();
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

        await expect(
          resolver.updateTempTeamCaptain(buildUser("home-captain-uuid"), "enc-uuid", {
            tempHomeCaptainId: "x",
            tempAwayCaptainId: "y",
          })
        ).rejects.toThrow(UnauthorizedException);
        expect(encounter.update).not.toHaveBeenCalled();
      });

      it.each([
        ["the home captain", "home-captain-uuid", { tempHomeCaptainId: "x" }],
        ["the away captain", "away-captain-uuid", { tempAwayCaptainId: "x" }],
        ["the away temporary captain", "temp-away-uuid", { tempAwayCaptainId: null }],
        // The encounter form lets the game leader set both captains.
        [
          "the game leader on both sides",
          "leader-uuid",
          { tempHomeCaptainId: "x", tempAwayCaptainId: "y" },
        ],
      ])("allows %s without any permission", async (_role, userId, data) => {
        // Started an hour ago, so the game leader is inside the period.
        const encounter = makeDbEncounter({ date: new Date(Date.now() - 60 * 60 * 1000) });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        const user = buildUser(userId);

        await expect(resolver.updateTempTeamCaptain(user, "enc-uuid", data as never)).resolves.toBe(
          true
        );

        if (userId !== "leader-uuid") expect(user.hasAnyPermission).not.toHaveBeenCalled();
        expect(encounter.update).toHaveBeenCalledWith(data, expect.any(Object));
        expect((await transaction()).commit).toHaveBeenCalled();
      });

      describe("game leader period", () => {
        const date = new Date("2026-10-24T18:00:00Z");
        const HOUR = 60 * 60 * 1000;
        const data = { tempHomeCaptainId: "x", tempAwayCaptainId: "y" };

        afterEach(() => jest.useRealTimers());

        const run = async (now: Date, userId = "leader-uuid", overrides = {}) => {
          jest.useFakeTimers({ now });
          const encounter = makeDbEncounter({ date, ...overrides });
          jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
          const warn = jest.spyOn(resolver["logger"], "warn").mockImplementation();
          const result = resolver.updateTempTeamCaptain(buildUser(userId), "enc-uuid", data);
          return { encounter, warn, result };
        };

        it.each([
          ["at the planned start", 0],
          ["during the encounter", 2 * HOUR],
          ["at start + 36h", 36 * HOUR],
        ])("allows the game leader on both sides %s", async (_label, offset) => {
          const { encounter, result } = await run(new Date(date.getTime() + offset));

          await expect(result).resolves.toBe(true);
          expect(encounter.update).toHaveBeenCalledWith(data, expect.any(Object));
        });

        it("refuses the game leader once the encounter is finished with ENCOUNTER_FINISHED", async () => {
          const { encounter, warn, result } = await run(
            new Date(date.getTime() + 2 * HOUR),
            "leader-uuid",
            { finished: true }
          );

          await expect(result).rejects.toMatchObject({
            extensions: { code: ErrorCode.ENCOUNTER_FINISHED, encounterId: "enc-uuid" },
          });
          expect(encounter.update).not.toHaveBeenCalled();
          expect(warn).toHaveBeenCalledWith(expect.stringContaining(ErrorCode.ENCOUNTER_FINISHED));
        });

        it("refuses the game leader before the start with ENCOUNTER_NOT_STARTED, and logs it", async () => {
          const { encounter, warn, result } = await run(new Date(date.getTime() - 1000));

          await expect(result).rejects.toMatchObject({
            extensions: {
              code: ErrorCode.ENCOUNTER_NOT_STARTED,
              encounterId: "enc-uuid",
              startsAt: "2026-10-24T18:00:00.000Z",
            },
          });
          expect(encounter.update).not.toHaveBeenCalled();
          expect((await transaction()).rollback).toHaveBeenCalled();
          expect(warn).toHaveBeenCalledWith(expect.stringContaining("enc-uuid"));
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(ErrorCode.ENCOUNTER_NOT_STARTED)
          );
        });

        it("refuses the game leader after 36 hours with RESULT_EDIT_WINDOW_CLOSED, and logs it", async () => {
          const { encounter, warn, result } = await run(new Date(date.getTime() + 36 * HOUR + 1));

          await expect(result).rejects.toMatchObject({
            extensions: {
              code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED,
              encounterId: "enc-uuid",
              deadline: "2026-10-26T06:00:00.000Z",
            },
          });
          expect(encounter.update).not.toHaveBeenCalled();
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(ErrorCode.RESULT_EDIT_WINDOW_CLOSED)
          );
        });

        it.each([
          ["the home captain", "home-captain-uuid", { tempHomeCaptainId: "z" }],
          ["the away temporary captain", "temp-away-uuid", { tempAwayCaptainId: "z" }],
        ])("does not limit %s by the period", async (_role, userId, own) => {
          jest.useFakeTimers({ now: new Date(date.getTime() + 100 * HOUR) });
          const encounter = makeDbEncounter({ date });
          jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

          await expect(
            resolver.updateTempTeamCaptain(buildUser(userId), "enc-uuid", own)
          ).resolves.toBe(true);
        });

        it("does not limit a game leader holding a claim by the period", async () => {
          jest.useFakeTimers({ now: new Date(date.getTime() - 5 * HOUR) });
          const encounter = makeDbEncounter({ date });
          jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

          await expect(
            resolver.updateTempTeamCaptain(buildUser("leader-uuid", true), "enc-uuid", data)
          ).resolves.toBe(true);
        });

        it("keeps refusing a replaced game leader with UnauthorizedException", async () => {
          const { result } = await run(new Date(date.getTime() + HOUR), "old-leader-uuid");

          await expect(result).rejects.toThrow(UnauthorizedException);
        });
      });

      it("allows a user with that side's club permission", async () => {
        const encounter = makeDbEncounter();
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);

        await expect(
          resolver.updateTempTeamCaptain(buildUser("club-admin-uuid", true), "enc-uuid", {
            tempAwayCaptainId: "x",
          })
        ).resolves.toBe(true);
      });
    });
  });

  describe("updateEncounterCompetition", () => {
    const resultEnterer = {
      id: "leader-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(true),
    } as unknown as Player;

    const outsider = {
      id: "outsider-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(false),
    } as unknown as Player;

    const confirm = { finished: true, enteredOn: new Date("2026-10-29T20:00:00Z") };

    function makeDbEncounter(overrides: Record<string, unknown> = {}) {
      const encounter = {
        id: "enc-uuid",
        visualCode: "VC001",
        finished: false,
        enteredOn: null,
        scoresSyncedAt: null,
        gameLeaderId: "leader-uuid",
        home: { clubId: "home-club" },
        away: { clubId: "away-club" },
        toJSON: () => ({ id: "enc-uuid" }),
        ...overrides,
      } as unknown as EncounterCompetition;
      // Like Sequelize, update() resolves to the instance itself.
      encounter.update = jest.fn().mockResolvedValue(encounter);
      return encounter;
    }

    function useTransaction(commit: jest.Mock = jest.fn().mockResolvedValue(undefined)) {
      const tx = { commit, rollback: jest.fn().mockResolvedValue(undefined) };
      (
        resolver["_sequelize"] as unknown as { transaction: jest.Mock }
      ).transaction.mockResolvedValue(tx);
      return tx;
    }

    it("rejects a user without result rights and never touches the queue", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(makeDbEncounter());
      const tx = useTransaction();

      await expect(
        resolver.updateEncounterCompetition(outsider, "enc-uuid", { ...confirm })
      ).rejects.toThrow(UnauthorizedException);

      expect(tx.commit).not.toHaveBeenCalled();
      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("requests the toernooi.nl push only after the result is committed", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(makeDbEncounter());
      const tx = useTransaction();

      await expect(
        resolver.updateEncounterCompetition(resultEnterer, "enc-uuid", { ...confirm })
      ).resolves.toEqual({ id: "enc-uuid" });

      expect(syncQueue.add).toHaveBeenCalledWith(
        Sync.EnterScores,
        { encounterId: "enc-uuid" },
        expect.objectContaining({ jobId: "enter-scores-enc-uuid" })
      );
      expect(tx.commit.mock.invocationCallOrder[0]).toBeLessThan(
        syncQueue.add.mock.invocationCallOrder[0]
      );
    });

    it("still requests a push on a later update while a finished result is not synced", async () => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeDbEncounter({ finished: true, enteredOn: confirm.enteredOn }));
      useTransaction();

      await resolver.updateEncounterCompetition(resultEnterer, "enc-uuid", { comments: "late" });

      expect(syncQueue.add).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["the result was already synced", { scoresSyncedAt: new Date() }, { ...confirm }],
      ["the encounter is not finished", {}, { comments: "still playing" }],
      ["the result is not entered", {}, { finished: true }],
    ])("does not request a push when %s", async (_, encounterOverrides, data) => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeDbEncounter(encounterOverrides));
      useTransaction();

      await resolver.updateEncounterCompetition(resultEnterer, "enc-uuid", data);

      expect(syncQueue.getJob).not.toHaveBeenCalled();
      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("retries a failed push when the result is confirmed again", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(makeDbEncounter());
      useTransaction();
      const failed = {
        failedReason: "[SAVE_FAILED] save did not stick",
        getState: jest.fn().mockResolvedValue("failed"),
        retry: jest.fn().mockResolvedValue(undefined),
      };
      syncQueue.getJob.mockResolvedValue(failed);

      await resolver.updateEncounterCompetition(resultEnterer, "enc-uuid", { ...confirm });

      expect(failed.retry).toHaveBeenCalled();
      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("does not push and surfaces the commit error when the commit fails", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(makeDbEncounter());
      const tx = useTransaction(jest.fn().mockRejectedValue(new Error("connection lost")));

      await expect(
        resolver.updateEncounterCompetition(resultEnterer, "enc-uuid", { ...confirm })
      ).rejects.toThrow("connection lost");

      expect(tx.rollback).not.toHaveBeenCalled();
      expect(syncQueue.getJob).not.toHaveBeenCalled();
      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("rolls back and does not push when the update fails", async () => {
      const encounter = makeDbEncounter();
      encounter.update = jest.fn().mockRejectedValue(new Error("DB failure"));
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
      const tx = useTransaction();

      await expect(
        resolver.updateEncounterCompetition(resultEnterer, "enc-uuid", { ...confirm })
      ).rejects.toThrow("DB failure");

      expect(tx.rollback).toHaveBeenCalled();
      expect(tx.commit).not.toHaveBeenCalled();
      expect(syncQueue.add).not.toHaveBeenCalled();
    });

    it("returns the saved result when the queue fails after the commit", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(makeDbEncounter());
      const tx = useTransaction();
      syncQueue.add.mockRejectedValue(new Error("redis down"));

      await expect(
        resolver.updateEncounterCompetition(resultEnterer, "enc-uuid", { ...confirm })
      ).resolves.toEqual({ id: "enc-uuid" });

      expect(tx.commit).toHaveBeenCalled();
      expect(tx.rollback).not.toHaveBeenCalled();
    });

    describe("result rights", () => {
      const HOUR = 60 * 60 * 1000;
      const withinWindow = () => new Date(Date.now() - 2 * HOUR);
      const afterWindow = () => new Date(Date.now() - 37 * HOUR);

      const userWith = (id: string, claims: string[] = []) =>
        ({
          id,
          hasAnyPermission: jest.fn(async (permissions: string[]) =>
            permissions.some((permission) => claims.includes(permission))
          ),
        }) as unknown as Player;

      const gameLeader = userWith("leader-uuid");
      const homeClubAdmin = userWith("home-admin-uuid", ["home-club_enter:results"]);
      const awayClubAdmin = userWith("away-admin-uuid", ["away-club_enter:results"]);
      const encounterAdmin = userWith("admin-uuid", ["change-any:encounter"]);

      async function expectWindowClosed(promise: Promise<unknown>) {
        const error = await promise.catch((e) => e);
        expect(error).toBeInstanceOf(GraphQLError);
        expect((error as GraphQLError).extensions["code"]).toBe(
          ErrorCode.RESULT_EDIT_WINDOW_CLOSED
        );
      }

      it.each([
        ["the game leader", gameLeader],
        ["the home club admin", homeClubAdmin],
      ])("lets %s confirm the result within 36 hours", async (_, user) => {
        const encounter = makeDbEncounter({ date: withinWindow() });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        useTransaction();

        await expect(
          resolver.updateEncounterCompetition(user, "enc-uuid", { ...confirm })
        ).resolves.toEqual({ id: "enc-uuid" });
        expect(encounter.update).toHaveBeenCalled();
      });

      it("refuses the game leader reopening a finished encounter with ENCOUNTER_FINISHED", async () => {
        const encounter = makeDbEncounter({ date: withinWindow(), finished: true });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        const tx = useTransaction();
        const warn = jest.spyOn(resolver["logger"], "warn").mockImplementation();

        await expect(
          resolver.updateEncounterCompetition(gameLeader, "enc-uuid", { finished: false })
        ).rejects.toMatchObject({
          extensions: { code: ErrorCode.ENCOUNTER_FINISHED, encounterId: "enc-uuid" },
        });
        expect(encounter.update).not.toHaveBeenCalled();
        expect(tx.rollback).toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(ErrorCode.ENCOUNTER_FINISHED));
      });

      it("lets the game leader correct a finished encounter without reopening it", async () => {
        const encounter = makeDbEncounter({ date: withinWindow(), finished: true });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        useTransaction();

        await expect(
          resolver.updateEncounterCompetition(gameLeader, "enc-uuid", { ...confirm })
        ).resolves.toEqual({ id: "enc-uuid" });
      });

      it.each([
        ["the home club admin", homeClubAdmin],
        ["an encounter admin", encounterAdmin],
      ])("lets %s reopen a finished encounter", async (_, user) => {
        const encounter = makeDbEncounter({ date: withinWindow(), finished: true });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        useTransaction();

        await expect(
          resolver.updateEncounterCompetition(user, "enc-uuid", { finished: false })
        ).resolves.toEqual({ id: "enc-uuid" });
        expect(encounter.update).toHaveBeenCalled();
      });

      it("rejects the away club admin, even within 36 hours", async () => {
        const encounter = makeDbEncounter({ date: withinWindow() });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        const tx = useTransaction();

        await expect(
          resolver.updateEncounterCompetition(awayClubAdmin, "enc-uuid", { ...confirm })
        ).rejects.toThrow(UnauthorizedException);
        expect(encounter.update).not.toHaveBeenCalled();
        expect(tx.rollback).toHaveBeenCalled();
      });

      it.each([
        ["the game leader", gameLeader],
        ["the home club admin", homeClubAdmin],
      ])("stops %s once 36 hours have passed", async (_, user) => {
        const encounter = makeDbEncounter({ date: afterWindow() });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        const tx = useTransaction();

        await expectWindowClosed(
          resolver.updateEncounterCompetition(user, "enc-uuid", { ...confirm })
        );
        expect(encounter.update).not.toHaveBeenCalled();
        expect(tx.rollback).toHaveBeenCalled();
        expect(syncQueue.add).not.toHaveBeenCalled();
      });

      it("still rejects a user without result rights as unauthorized after 36 hours", async () => {
        jest
          .spyOn(EncounterCompetition, "findByPk")
          .mockResolvedValue(makeDbEncounter({ date: afterWindow() }));
        useTransaction();

        await expect(
          resolver.updateEncounterCompetition(awayClubAdmin, "enc-uuid", { ...confirm })
        ).rejects.toThrow(UnauthorizedException);
      });

      it("lets an encounter admin correct the result after 36 hours", async () => {
        const encounter = makeDbEncounter({ date: afterWindow() });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        useTransaction();

        await expect(
          resolver.updateEncounterCompetition(encounterAdmin, "enc-uuid", { ...confirm })
        ).resolves.toEqual({ id: "enc-uuid" });
        expect(encounter.update).toHaveBeenCalled();
      });

      it("applies the per-side captain check when a temporary captain is sent", async () => {
        const encounter = makeDbEncounter({ date: withinWindow() });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        useTransaction();

        await expect(
          resolver.updateEncounterCompetition(homeClubAdmin, "enc-uuid", {
            tempAwayCaptainId: "home-admin-uuid",
          })
        ).rejects.toThrow(UnauthorizedException);
        expect(encounter.update).not.toHaveBeenCalled();
      });

      it("lets the game leader set the temporary captain of either side", async () => {
        const encounter = makeDbEncounter({ date: withinWindow() });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        useTransaction();

        await expect(
          resolver.updateEncounterCompetition(gameLeader, "enc-uuid", {
            tempHomeCaptainId: "p1",
            tempAwayCaptainId: "p2",
          })
        ).resolves.toEqual({ id: "enc-uuid" });
      });
    });
  });
});

describe("EncounterCompetitionResolver — playerEncounterCompetitions", () => {
  let resolver: EncounterCompetitionResolver;
  let sequelizeQuerySpy: jest.SpyInstance;
  const queryMock = jest.fn();

  beforeEach(async () => {
    const module = await makeModule({ query: queryMock });
    resolver = module.get<EncounterCompetitionResolver>(EncounterCompetitionResolver);
    sequelizeQuerySpy = queryMock;
  });

  afterEach(() => jest.restoreAllMocks());

  it("returns [] when user has no id", async () => {
    const result = await resolver.playerEncounterCompetitions(makePlayer(undefined), {});
    expect(result).toEqual([]);
    expect(sequelizeQuerySpy).not.toHaveBeenCalled();
  });

  it("returns [] when raw query finds no matching encounters", async () => {
    sequelizeQuerySpy.mockResolvedValue([]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([]);

    const result = await resolver.playerEncounterCompetitions(makePlayer("player-1"), {});
    expect(result).toEqual([]);
    expect(EncounterCompetition.findAll).not.toHaveBeenCalled();
  });

  it("returns [] when raw query result is not an array (defensive guard)", async () => {
    sequelizeQuerySpy.mockResolvedValue(null as never);

    const result = await resolver.playerEncounterCompetitions(makePlayer("player-1"), {});
    expect(result).toEqual([]);
  });

  it("returns [] and does not throw when raw query rejects", async () => {
    sequelizeQuerySpy.mockRejectedValue(new Error("DB exploded"));

    const result = await resolver.playerEncounterCompetitions(makePlayer("player-1"), {});
    expect(result).toEqual([]);
  });

  it("fetches encounters by IDs returned from raw query", async () => {
    const enc1 = makeEncounterModel("enc-1");
    const enc2 = makeEncounterModel("enc-2");

    sequelizeQuerySpy.mockResolvedValue([
      { id: "enc-1", date: new Date() },
      { id: "enc-2", date: new Date() },
    ]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([enc1, enc2]);

    const result = await resolver.playerEncounterCompetitions(makePlayer("player-1"), {
      take: 3,
      skip: 0,
    });

    expect(result).toEqual([enc1, enc2]);
    expect(EncounterCompetition.findAll).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { [Op.in]: ["enc-1", "enc-2"] } },
      })
    );
  });

  it("passes playerId as replacement to raw query", async () => {
    sequelizeQuerySpy.mockResolvedValue([]);

    await resolver.playerEncounterCompetitions(makePlayer("player-abc"), {});

    expect(sequelizeQuerySpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        replacements: { playerId: "player-abc" },
        type: QueryTypes.SELECT,
      })
    );
  });

  it("skips rows with non-string id in raw query result", async () => {
    sequelizeQuerySpy.mockResolvedValue([{ id: 42 }, { id: "valid-enc" }, null, {}]);
    const enc = makeEncounterModel("valid-enc");
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([enc]);

    const result = await resolver.playerEncounterCompetitions(makePlayer("player-1"), {});
    expect(result).toEqual([enc]);
  });

  it("uses CTE + UNION query shape, not correlated subquery", async () => {
    sequelizeQuerySpy.mockResolvedValue([]);

    await resolver.playerEncounterCompetitions(makePlayer("player-1"), {});

    const sql: string = sequelizeQuerySpy.mock.calls[0][0];

    // CTE must pre-compute completed encounters once
    expect(sql).toMatch(/WITH\s+completed\s+AS/i);
    // UNION branches replace the multi-join
    expect(sql).toMatch(/\bUNION\b/i);
    // Must NOT use a correlated subquery for the 8-game check
    expect(sql).not.toMatch(/SELECT\s+COUNT\s*\(\s*\*\s*\)\s*FROM\s+event\."Games"/i);
  });
});
