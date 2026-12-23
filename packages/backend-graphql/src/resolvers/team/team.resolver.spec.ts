import { Test, TestingModule } from "@nestjs/testing";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { BadRequestException, Logger, NotFoundException } from "@nestjs/common";
import { GraphQLError } from "graphql";
import { Sequelize } from "sequelize-typescript";
import {
  AdminSetting,
  AuditService,
  Club,
  ClubPlayerMembership,
  EncounterCompetition,
  EntryCompetitionPlayersInputType,
  EventEntry,
  Location,
  Player,
  Team,
  TeamNewInput,
  TeamPlayerMembership,
  TeamUpdateInput,
} from "@badman/backend-database";
import { IndexCalculationInput, IndexCalculationService } from "@badman/backend-enrollment";
import { TeamAssociationService } from "./team-association.service";

const teamAssociationServiceStub = (): Partial<TeamAssociationService> => ({
  getCaptain: jest.fn().mockResolvedValue(null),
  getClub: jest.fn().mockResolvedValue(null),
  getPrefferedLocation: jest.fn().mockResolvedValue(null),
  getEntry: jest.fn().mockResolvedValue(null),
  getPlayers: jest.fn().mockResolvedValue([]),
});
import {
  LoggingAction,
  membershipCheckInstant,
  SubEventTypeEnum,
  TeamPlayerAddedVia,
} from "@badman/utils";
import { Op } from "sequelize";
import { ErrorCode } from "../../utils";
import { TeamsResolver } from "./team.resolver";

const CLUB_UUID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const MISSING_UUID = "00000000-0000-0000-0000-000000000000";

describe("TeamsResolver.createTeam", () => {
  let resolver: TeamsResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const userWithPermission = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  const stubClub = (id = CLUB_UUID) =>
    ({ id, name: "Test club", abbreviation: "TC" }) as unknown as Club;

  const baseInput = (overrides: Partial<TeamNewInput> = {}): TeamNewInput =>
    ({
      clubId: CLUB_UUID,
      season: 2026,
      type: SubEventTypeEnum.MX,
      teamNumber: 1,
      name: "TC 1",
      ...overrides,
    }) as TeamNewInput;

  const stubCreatedTeam = (overrides?: Partial<{ id: string; clubId: string }>) => {
    const setClub = jest.fn().mockResolvedValue(undefined);
    const addPlayer = jest.fn().mockResolvedValue(undefined);
    return {
      id: overrides?.id ?? "new-team-uuid",
      clubId: overrides?.clubId ?? CLUB_UUID,
      name: "TC 1",
      type: SubEventTypeEnum.MX,
      setClub,
      addPlayer,
      _setClub: setClub,
      _addPlayer: addPlayer,
    } as unknown as Team & { _setClub: jest.Mock; _addPlayer: jest.Mock };
  };

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamsResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
        {
          provide: IndexCalculationService,
          useValue: {
            calculate: jest.fn().mockResolvedValue([]),
            calculateOne: jest.fn().mockResolvedValue({
              _tag: "success",
              key: "team-key",
              index: 0,
              contributingPlayers: [],
              missingPlayerCount: 0,
              resolvedPlayers: [],
            }),
          },
        },
        {
          provide: TeamAssociationService,
          useValue: teamAssociationServiceStub(),
        },
      ],
    }).compile();
    resolver = module.get<TeamsResolver>(TeamsResolver);
    // Default: the enrollment is open
    jest
      .spyOn(AdminSetting, "findOne")
      .mockResolvedValue({ enabled: true, startDate: null, endDate: null } as AdminSetting);
    // Default: the club has no team with the link yet, and no other club uses it (BAD-482)
    jest.spyOn(Team, "findOne").mockResolvedValue(null);
    jest.spyOn(Team, "findAll").mockResolvedValue([]);
  });

  afterEach(() => jest.restoreAllMocks());

  // A new team only takes a captain, locations and a link of its own club (BAD-482).
  describe("club checks (BAD-482)", () => {
    const OTHER_CLUB = "11111111-2222-4333-8444-555555555555";
    const PLAYER = "22222222-3333-4444-8555-666666666666";
    const LOCATION = "33333333-4444-4555-8666-777777777777";
    const clubAdmin = () =>
      ({
        id: "user-uuid",
        hasAnyPermission: jest.fn(async (asked: string[]) =>
          asked.includes(`${CLUB_UUID}_edit:club`)
        ),
      }) as unknown as Player;
    const globalAdmin = () =>
      ({
        id: "user-uuid",
        hasAnyPermission: jest.fn(async (asked: string[]) => asked.includes("edit-any:club")),
      }) as unknown as Player;

    const refusedField = async (promise: Promise<unknown>) => {
      const err = (await promise.then(
        () => undefined,
        (e: unknown) => e
      )) as GraphQLError;
      expect(err).toBeInstanceOf(GraphQLError);
      expect(err.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
      return err.extensions["field"];
    };

    beforeEach(() => {
      jest.spyOn(Club, "findByPk").mockResolvedValue(stubClub());
    });

    it("refuses a captain without a confirmed membership of the club", async () => {
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);
      const create = jest.spyOn(Team, "create");

      await expect(
        refusedField(resolver.createTeam(baseInput({ captainId: PLAYER }), false, clubAdmin()))
      ).resolves.toBe("captainId");
      expect(create).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("accepts a captain who is a member of the club", async () => {
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue({ id: "m" } as never);
      jest.spyOn(Team, "create").mockResolvedValue(stubCreatedTeam());

      const result = await resolver.createTeam(
        baseInput({ captainId: PLAYER }),
        false,
        clubAdmin()
      );
      expect(result.alreadyExisted).toBe(false);
    });

    it.each(["prefferedLocationId", "prefferedLocation2Id"] as const)(
      "refuses %s of another club",
      async (field) => {
        jest
          .spyOn(Location, "findByPk")
          .mockResolvedValue({ id: LOCATION, clubId: OTHER_CLUB } as Location);
        const create = jest.spyOn(Team, "create");

        await expect(
          refusedField(resolver.createTeam(baseInput({ [field]: LOCATION }), false, clubAdmin()))
        ).resolves.toBe(field);
        expect(create).not.toHaveBeenCalled();
      }
    );

    it("refuses a link an earlier team of another club uses", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([{ clubId: OTHER_CLUB, season: 2025 } as Team]);
      const create = jest.spyOn(Team, "create");

      await expect(
        refusedField(resolver.createTeam(baseInput({ link: "their-link" }), false, clubAdmin()))
      ).resolves.toBe("link");
      expect(create).not.toHaveBeenCalled();
    });

    it("never returns another club's team for the same season as already existing", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([{ clubId: OTHER_CLUB, season: 2026 } as Team]);
      // Another club has a team with the link this season; the match only finds it by that club.
      jest
        .spyOn(Team, "findOne")
        .mockImplementation((async (options: { where: { clubId?: string } }) =>
          options.where.clubId === OTHER_CLUB
            ? ({ id: "their-team", clubId: OTHER_CLUB } as unknown as Team)
            : null) as never);

      await expect(
        refusedField(resolver.createTeam(baseInput({ link: "their-link" }), false, globalAdmin()))
      ).resolves.toBe("link");
    });

    it("lets a global club admin continue another club's link from an earlier season", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([{ clubId: OTHER_CLUB, season: 2025 } as Team]);
      jest.spyOn(Team, "findOne").mockResolvedValue(null);
      jest.spyOn(Team, "create").mockResolvedValue(stubCreatedTeam());

      const result = await resolver.createTeam(
        baseInput({ link: "their-link" }),
        false,
        globalAdmin()
      );
      expect(result.alreadyExisted).toBe(false);
    });

    it("matches an existing team for the same season only within the club", async () => {
      const findOne = jest.spyOn(Team, "findOne").mockResolvedValue(null);
      jest.spyOn(Team, "create").mockResolvedValue(stubCreatedTeam());

      await resolver.createTeam(baseInput({ link: "own-link" }), false, clubAdmin());

      expect(findOne.mock.calls[0][0]?.where).toEqual({
        link: "own-link",
        season: 2026,
        clubId: CLUB_UUID,
      });
    });

    it("returns a team Badminton Vlaanderen moved to the club as already existing on re-submission", async () => {
      // The team kept its link; until the move it was another club's.
      const moved = { id: "moved-team", clubId: CLUB_UUID } as unknown as Team;
      const findOne = jest
        .spyOn(Team, "findOne")
        .mockImplementation((async (options: { where: { clubId?: string } }) =>
          options.where.clubId === CLUB_UUID ? moved : null) as never);
      const findAll = jest
        .spyOn(Team, "findAll")
        .mockResolvedValue([{ clubId: OTHER_CLUB, season: 2025 } as Team]);

      const result = await resolver.createTeam(
        baseInput({ link: "moved-link" }),
        false,
        clubAdmin()
      );

      expect(result).toEqual({ teamId: "moved-team", clubId: CLUB_UUID, alreadyExisted: true });
      expect(findOne).toHaveBeenCalled();
      expect(findAll).not.toHaveBeenCalled();
    });

    it("continues a moved team's link in the season after the move", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([
        { clubId: CLUB_UUID, season: 2025 },
        { clubId: OTHER_CLUB, season: 2024 },
      ] as Team[]);
      jest.spyOn(Team, "create").mockResolvedValue(stubCreatedTeam());

      const result = await resolver.createTeam(
        baseInput({ link: "moved-link" }),
        false,
        clubAdmin()
      );
      expect(result.alreadyExisted).toBe(false);
    });

    it("createTeams names the refused team by its position in the input", async () => {
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);
      jest.spyOn(Team, "max").mockResolvedValue(0);
      jest.spyOn(Team, "create").mockResolvedValue(stubCreatedTeam());

      // Teams are created in team number order, so the second input goes first.
      const err = (await resolver
        .createTeams(
          [
            baseInput({ captainId: PLAYER, teamNumber: 2, name: "TC 2" }),
            baseInput({ teamNumber: 1 }),
          ],
          false,
          clubAdmin()
        )
        .then(
          () => undefined,
          (e: unknown) => e
        )) as GraphQLError;

      expect(err.extensions).toEqual(
        expect.objectContaining({
          code: ErrorCode.BAD_USER_INPUT,
          field: "captainId",
          inputIndex: 0,
        })
      );
    });

    it("createTeams refuses the whole batch when one team has a captain of another club", async () => {
      jest
        .spyOn(ClubPlayerMembership, "findOne")
        .mockResolvedValueOnce({ id: "m" } as never)
        .mockResolvedValueOnce(null);
      jest.spyOn(Team, "max").mockResolvedValue(0);
      jest.spyOn(Team, "create").mockResolvedValue(stubCreatedTeam());

      await expect(
        refusedField(
          resolver.createTeams(
            [
              baseInput({ captainId: PLAYER, teamNumber: 1 }),
              baseInput({ captainId: PLAYER, teamNumber: 2, name: "TC 2" }),
            ],
            false,
            clubAdmin()
          )
        )
      ).resolves.toBe("captainId");
      expect(mockTransaction.commit).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });

  // One deadline for every enrollment path (C320 art. 21§1, 22§1; BAD-399).
  describe("enrollment window", () => {
    const clubEditor = () =>
      ({
        id: "user-uuid",
        hasAnyPermission: jest.fn(async (asked: string[]) =>
          asked.includes(`${CLUB_UUID}_edit:club`)
        ),
      }) as unknown as Player;

    it("refuses a club when the enrollment is closed, before any write", async () => {
      jest
        .spyOn(AdminSetting, "findOne")
        .mockResolvedValue({ enabled: false, startDate: null, endDate: null } as AdminSetting);
      const txSpy = jest.spyOn(resolver["_sequelize"], "transaction");

      await expect(resolver.createTeam(baseInput(), false, clubEditor())).rejects.toMatchObject({
        extensions: { code: ErrorCode.ENROLLMENT_CLOSED },
      });
      expect(txSpy).not.toHaveBeenCalled();
    });

    it("lets Badminton Vlaanderen create a team when the enrollment is closed", async () => {
      const findOne = jest
        .spyOn(AdminSetting, "findOne")
        .mockResolvedValue({ enabled: false, startDate: null, endDate: null } as AdminSetting);
      const bv = {
        id: "bv-uuid",
        hasAnyPermission: jest.fn(async (asked: string[]) => asked.includes("change:enrollment")),
      } as unknown as Player;
      jest
        .spyOn(
          resolver as unknown as { _createTeamCore: () => Promise<unknown> },
          "_createTeamCore"
        )
        .mockResolvedValue({
          result: { teamId: "new-team-uuid", alreadyExisted: false },
        });

      await expect(resolver.createTeam(baseInput(), false, bv)).resolves.toEqual({
        teamId: "new-team-uuid",
        alreadyExisted: false,
      });
      expect(findOne).not.toHaveBeenCalled();
    });
  });

  it("throws BAD_USER_INPUT and logs warn when clubId is not a UUID", async () => {
    const user = userWithPermission(true);
    const txSpy = jest.spyOn(resolver["_sequelize"], "transaction");
    const warnSpy = jest.spyOn(Logger.prototype, "warn");

    try {
      await resolver.createTeam(baseInput({ clubId: "smash-for-fun" }), false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e).toBeInstanceOf(GraphQLError);
      expect(e.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
      expect(e.extensions["field"]).toBe("clubId");
      expect(e.extensions["value"]).toBe("smash-for-fun");
    }

    expect(mockTransaction.commit).not.toHaveBeenCalled();
    expect(mockTransaction.rollback).not.toHaveBeenCalled();
    expect(txSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ code: ErrorCode.BAD_USER_INPUT, field: "clubId" })
    );
  });

  it("returns CLUB_NOT_FOUND and rolls back when the club is missing (UUID not in DB)", async () => {
    const user = userWithPermission(true);
    jest.spyOn(Club, "findByPk").mockResolvedValue(null);

    try {
      await resolver.createTeam(baseInput({ clubId: MISSING_UUID }), false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("CLUB_NOT_FOUND");
      expect(e.extensions["clubId"]).toBe(MISSING_UUID);
    }

    expect(mockTransaction.rollback).toHaveBeenCalled();
    expect(mockTransaction.commit).not.toHaveBeenCalled();
  });

  it("returns PERMISSION_DENIED with clubId in extensions when the user lacks permission", async () => {
    const user = userWithPermission(false);
    const dbClub = stubClub();
    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);

    try {
      await resolver.createTeam(baseInput(), false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("PERMISSION_DENIED");
      expect(e.extensions["userId"]).toBe("user-uuid");
      expect(e.extensions["clubId"]).toBe(CLUB_UUID);
    }

    expect(user.hasAnyPermission).toHaveBeenCalledWith([`${dbClub.id}_edit:club`, "edit-any:club"]);
    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("returns alreadyExisted: true with no writes when (link, season) already exists (US2 idempotency)", async () => {
    const user = userWithPermission(true);
    const dbClub = stubClub();
    const existing = {
      id: "existing-team-uuid",
      clubId: dbClub.id,
    } as unknown as Team;

    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "findOne").mockResolvedValue(existing);
    const createSpy = jest.spyOn(Team, "create");
    const maxSpy = jest.spyOn(Team, "max");

    const result = await resolver.createTeam(baseInput({ link: "shared-link" }), false, user);

    expect(result).toEqual({
      teamId: "existing-team-uuid",
      clubId: dbClub.id,
      alreadyExisted: true,
    });
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    expect(mockTransaction.rollback).not.toHaveBeenCalled();
    // No writes: no Team.create, no teamNumber computation, no setClub, no entry/roster sync.
    expect(createSpy).not.toHaveBeenCalled();
    expect(maxSpy).not.toHaveBeenCalled();
  });

  it("falls through to fresh-create when link is provided but no row matches", async () => {
    const user = userWithPermission(true);
    const dbClub = stubClub();
    const created = stubCreatedTeam();

    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "findOne").mockResolvedValue(null);
    jest.spyOn(Team, "create").mockResolvedValue(created);

    const result = await resolver.createTeam(baseInput({ link: "no-match-link" }), false, user);

    expect(result.alreadyExisted).toBe(false);
    expect(result.teamId).toBe(created.id);
    expect(created._setClub).toHaveBeenCalled();
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("returns a fresh TeamResult on successful create with no link", async () => {
    const user = userWithPermission(true);
    const dbClub = stubClub();
    const created = stubCreatedTeam();
    const findOneSpy = jest.spyOn(Team, "findOne");

    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "create").mockResolvedValue(created);

    const result = await resolver.createTeam(baseInput(), false, user);

    expect(result).toEqual({
      teamId: created.id,
      clubId: dbClub.id,
      alreadyExisted: false,
    });
    expect(findOneSpy).not.toHaveBeenCalled(); // no link → no idempotency lookup
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("puts the players on the one team list as added by hand, ignoring regular/backup (BAD-497)", async () => {
    const user = userWithPermission(true);
    const created = stubCreatedTeam();
    const player = { id: "player-1" } as Player;
    jest.spyOn(Club, "findByPk").mockResolvedValue(stubClub());
    jest.spyOn(Team, "create").mockResolvedValue(created);
    jest.spyOn(Player, "findAll").mockResolvedValue([player]);

    await resolver.createTeam(
      baseInput({ players: [{ id: "player-1", membershipType: "BACKUP" } as never] }),
      false,
      user
    );

    expect(created._addPlayer).toHaveBeenCalledWith(player, {
      through: { addedVia: TeamPlayerAddedVia.MANUAL, start: expect.any(Date) },
      transaction: mockTransaction,
    });
  });

  it("adds a player sent twice once (BAD-497)", async () => {
    const created = stubCreatedTeam();
    const player = { id: "player-1" } as Player;
    jest.spyOn(Club, "findByPk").mockResolvedValue(stubClub());
    jest.spyOn(Team, "create").mockResolvedValue(created);
    jest.spyOn(Player, "findAll").mockResolvedValue([player]);

    await resolver.createTeam(
      baseInput({ players: [{ id: "player-1" }, { id: "player-1" }] as never }),
      false,
      userWithPermission(true)
    );

    expect(created._addPlayer).toHaveBeenCalledTimes(1);
  });

  it("returns PLAYER_NOT_FOUND when a roster player id does not exist", async () => {
    const user = userWithPermission(true);
    const dbClub = stubClub();
    const created = stubCreatedTeam();

    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "create").mockResolvedValue(created);
    jest.spyOn(Player, "findAll").mockResolvedValue([]); // none of the requested players exist

    const input = baseInput({
      players: [{ id: "missing-player", membershipType: "REGULAR" } as never],
    });

    try {
      await resolver.createTeam(input, false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("PLAYER_NOT_FOUND");
      expect(e.extensions["playerId"]).toBe("missing-player");
    }

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("propagates PLAYER_NOT_FOUND from IndexCalculationService", async () => {
    const user = userWithPermission(true);
    const dbClub = stubClub();
    const created = stubCreatedTeam();

    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "create").mockResolvedValue(created);
    jest
      .spyOn(EventEntry, "findOrCreate")
      .mockResolvedValue([
        { id: "entry-uuid", meta: {}, save: jest.fn().mockResolvedValue(undefined) } as never,
        true,
      ]);
    jest
      .spyOn(Player, "findAll")
      .mockResolvedValue([{ id: "player-1", gender: "M" } as unknown as Player]);

    // Override the service mock for this test: simulate PLAYER_NOT_FOUND.
    // The resolver should map this to ErrorCode.PLAYER_NOT_FOUND and roll back.
    const calculateMock = (
      resolver as unknown as {
        indexCalculationService: { calculate: jest.Mock };
      }
    ).indexCalculationService.calculate;
    calculateMock.mockResolvedValueOnce([
      {
        _tag: "failure",
        key: "entry-uuid",
        error: {
          code: "PLAYER_NOT_FOUND",
          message: "Players not found: player-1",
          playerIds: ["player-1"],
        },
      },
    ]);

    const input = baseInput({
      entry: {
        subEventId: "se-uuid",
        meta: {
          competition: {
            teamIndex: -1,
            players: [{ id: "player-1" } as never],
          },
        },
      } as never,
    });

    try {
      await resolver.createTeam(input, false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("PLAYER_NOT_FOUND");
      expect(e.extensions["playerIds"]).toContain("player-1");
    }

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("returns INTERNAL_ERROR (sanitized) on an unexpected throw and does not leak internals", async () => {
    const user = userWithPermission(true);
    const dbClub = stubClub();

    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "create").mockRejectedValue(new Error("boom: internal stuff"));

    try {
      await resolver.createTeam(baseInput(), false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("INTERNAL_ERROR");
      expect(e.message).not.toContain("boom: internal stuff");
    }

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });
});

describe("TeamsResolver.createTeams", () => {
  let resolver: TeamsResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const user = {
    id: "user-uuid",
    hasAnyPermission: jest.fn().mockResolvedValue(true),
  } as unknown as Player;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamsResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
        {
          provide: IndexCalculationService,
          useValue: {
            calculate: jest.fn().mockResolvedValue([]),
            calculateOne: jest.fn().mockResolvedValue({
              _tag: "success",
              key: "team-key",
              index: 0,
              contributingPlayers: [],
              missingPlayerCount: 0,
              resolvedPlayers: [],
            }),
          },
        },
        {
          provide: TeamAssociationService,
          useValue: teamAssociationServiceStub(),
        },
      ],
    }).compile();
    resolver = module.get<TeamsResolver>(TeamsResolver);
    // Default: no other club uses the link (BAD-482)
    jest.spyOn(Team, "findAll").mockResolvedValue([]);
  });

  afterEach(() => jest.restoreAllMocks());

  it("refuses a club when the enrollment is closed, before any write (BAD-399)", async () => {
    jest.spyOn(AdminSetting, "findOne").mockResolvedValue({
      enabled: false,
      startDate: null,
      endDate: "2020-05-22",
    } as AdminSetting);
    const clubEditor = {
      id: "user-uuid",
      hasAnyPermission: jest.fn(async (asked: string[]) =>
        asked.includes(`${CLUB_UUID}_edit:club`)
      ),
    } as unknown as Player;
    const txSpy = jest.spyOn(resolver["_sequelize"], "transaction");

    await expect(
      resolver.createTeams(
        [{ clubId: CLUB_UUID, season: 2026, type: SubEventTypeEnum.MX } as TeamNewInput],
        false,
        clubEditor
      )
    ).rejects.toMatchObject({ extensions: { code: ErrorCode.ENROLLMENT_CLOSED } });
    expect(txSpy).not.toHaveBeenCalled();
  });

  it("throws BAD_USER_INPUT and logs warn when any team's clubId is not a UUID", async () => {
    const warnSpy = jest.spyOn(Logger.prototype, "warn");

    const inputs: TeamNewInput[] = [
      {
        clubId: "smash-for-fun",
        season: 2026,
        type: SubEventTypeEnum.MX,
        teamNumber: 1,
        name: "Team A",
      } as TeamNewInput,
    ];

    try {
      await resolver.createTeams(inputs, false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e).toBeInstanceOf(GraphQLError);
      expect(e.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
      expect(e.extensions["field"]).toBe("clubId");
      expect(e.extensions["value"]).toBe("smash-for-fun");
    }

    expect(mockTransaction.commit).not.toHaveBeenCalled();
    expect(mockTransaction.rollback).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ code: ErrorCode.BAD_USER_INPUT, field: "clubId" })
    );
  });

  it("returns one TeamResult per input team", async () => {
    const dbClub = { id: CLUB_UUID, name: "Test club" } as unknown as Club;
    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    let counter = 0;
    jest.spyOn(Team, "create").mockImplementation(
      () =>
        ({
          id: `team-${++counter}`,
          clubId: dbClub.id,
          setClub: jest.fn().mockResolvedValue(undefined),
        }) as never
    );

    const inputs: TeamNewInput[] = [
      {
        clubId: dbClub.id,
        season: 2026,
        type: SubEventTypeEnum.MX,
        teamNumber: 1,
        name: "Team A",
      } as TeamNewInput,
      {
        clubId: dbClub.id,
        season: 2026,
        type: SubEventTypeEnum.NATIONAL,
        teamNumber: 1,
        name: "Team B",
      } as TeamNewInput,
    ];

    const results = await resolver.createTeams(inputs, false, user);

    expect(results).toHaveLength(2);
    results.forEach((r) => {
      expect(r).toHaveProperty("teamId");
      expect(r).toHaveProperty("clubId");
      expect(r).toHaveProperty("alreadyExisted", false);
    });
  });

  // T011: calculate() called once with all inputs when multiple teams have entries
  it("T011: calls calculate() exactly once with all team inputs when teams have player metadata", async () => {
    const dbClub = { id: CLUB_UUID, name: "Test club" } as unknown as Club;
    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    let counter = 0;
    jest.spyOn(Team, "create").mockImplementation(
      () =>
        ({
          id: `team-${++counter}`,
          clubId: dbClub.id,
          type: SubEventTypeEnum.MX,
          setClub: jest.fn(),
          addPlayer: jest.fn(),
        }) as never
    );
    jest
      .spyOn(EventEntry, "findOrCreate")
      .mockImplementation(() =>
        Promise.resolve([{ id: `entry-${counter}`, meta: {}, save: jest.fn() } as never, true])
      );
    const calculateSpy = jest
      .spyOn(
        (resolver as unknown as { indexCalculationService: { calculate: jest.Mock } })
          .indexCalculationService,
        "calculate"
      )
      .mockResolvedValue([
        {
          _tag: "success",
          key: "entry-1",
          index: 10,
          contributingPlayers: [],
          missingPlayerCount: 0,
          resolvedPlayers: [],
        },
        {
          _tag: "success",
          key: "entry-2",
          index: 20,
          contributingPlayers: [],
          missingPlayerCount: 0,
          resolvedPlayers: [],
        },
        {
          _tag: "success",
          key: "entry-3",
          index: 30,
          contributingPlayers: [],
          missingPlayerCount: 0,
          resolvedPlayers: [],
        },
      ] as never);

    const makeTeam = (n: number): TeamNewInput =>
      ({
        clubId: CLUB_UUID,
        season: 2026,
        type: SubEventTypeEnum.MX,
        teamNumber: n,
        name: `Team ${n}`,
        entry: {
          subEventId: `se-${n}`,
          meta: { competition: { teamIndex: -1, players: [{ id: `p-${n}` }] } },
        },
      }) as never;

    await resolver.createTeams([makeTeam(1), makeTeam(2), makeTeam(3)], false, user);

    expect(calculateSpy).toHaveBeenCalledTimes(1);
    const [inputs] = calculateSpy.mock.calls[0] as [IndexCalculationInput[]];
    expect(inputs).toHaveLength(3);
  });

  // T012: teams without player metadata excluded from batch
  it("T012: excludes teams without entry player metadata from the batch input", async () => {
    const dbClub = { id: CLUB_UUID, name: "Test club" } as unknown as Club;
    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    let counter = 0;
    jest.spyOn(Team, "create").mockImplementation(
      () =>
        ({
          id: `team-${++counter}`,
          clubId: dbClub.id,
          type: SubEventTypeEnum.MX,
          setClub: jest.fn(),
          addPlayer: jest.fn(),
        }) as never
    );
    jest
      .spyOn(EventEntry, "findOrCreate")
      .mockResolvedValue([{ id: "entry-1", meta: {}, save: jest.fn() } as never, true]);
    const calculateSpy = jest
      .spyOn(
        (resolver as unknown as { indexCalculationService: { calculate: jest.Mock } })
          .indexCalculationService,
        "calculate"
      )
      .mockResolvedValue([
        {
          _tag: "success",
          key: "entry-1",
          index: 10,
          contributingPlayers: [],
          missingPlayerCount: 0,
          resolvedPlayers: [],
        },
      ] as never);

    const withPlayers: TeamNewInput = {
      clubId: CLUB_UUID,
      season: 2026,
      type: SubEventTypeEnum.MX,
      teamNumber: 1,
      name: "Team A",
      entry: {
        subEventId: "se-1",
        meta: { competition: { teamIndex: -1, players: [{ id: "p-1" }] } },
      },
    } as never;
    const withoutPlayers: TeamNewInput = {
      clubId: CLUB_UUID,
      season: 2026,
      type: SubEventTypeEnum.MX,
      teamNumber: 2,
      name: "Team B",
    } as never;

    await resolver.createTeams([withPlayers, withoutPlayers], false, user);

    expect(calculateSpy).toHaveBeenCalledTimes(1);
    const [inputs] = calculateSpy.mock.calls[0] as [IndexCalculationInput[]];
    expect(inputs).toHaveLength(1);
  });

  // T013: failure in batch throws GraphQLError and rolls back
  it("T013: throws GraphQLError and rolls back when calculate() returns a failure", async () => {
    const dbClub = { id: CLUB_UUID, name: "Test club" } as unknown as Club;
    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "create").mockResolvedValue({
      id: "team-1",
      clubId: dbClub.id,
      type: SubEventTypeEnum.MX,
      setClub: jest.fn(),
      addPlayer: jest.fn(),
    } as never);
    jest
      .spyOn(EventEntry, "findOrCreate")
      .mockResolvedValue([{ id: "entry-1", meta: {}, save: jest.fn() } as never, true]);
    jest
      .spyOn(
        (resolver as unknown as { indexCalculationService: { calculate: jest.Mock } })
          .indexCalculationService,
        "calculate"
      )
      .mockResolvedValue([
        {
          _tag: "failure",
          key: "entry-1",
          error: {
            code: "PLAYER_NOT_FOUND",
            message: "Players not found: p-1",
            playerIds: ["p-1"],
          },
        },
      ] as never);

    const input: TeamNewInput = {
      clubId: CLUB_UUID,
      season: 2026,
      type: SubEventTypeEnum.MX,
      teamNumber: 1,
      name: "Team A",
      entry: {
        subEventId: "se-1",
        meta: { competition: { teamIndex: -1, players: [{ id: "p-1" }] } },
      },
    } as never;

    try {
      await resolver.createTeams([input], false, user);
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e).toBeInstanceOf(GraphQLError);
      expect(e.extensions["code"]).toBe(ErrorCode.PLAYER_NOT_FOUND);
    }
    expect(mockTransaction.rollback).toHaveBeenCalled();
    expect(mockTransaction.commit).not.toHaveBeenCalled();
  });

  // T014: all teams already existed — calculate not called
  it("T014: does not call calculate() when all teams already existed (idempotent re-submit)", async () => {
    const dbClub = { id: CLUB_UUID, name: "Test club" } as unknown as Club;
    const existingTeam = { id: "existing-team", clubId: dbClub.id } as unknown as Team;
    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    jest.spyOn(Team, "findOne").mockResolvedValue(existingTeam);
    const calculateSpy = jest.spyOn(
      (resolver as unknown as { indexCalculationService: { calculate: jest.Mock } })
        .indexCalculationService,
      "calculate"
    );

    const input: TeamNewInput = {
      clubId: CLUB_UUID,
      season: 2026,
      type: SubEventTypeEnum.MX,
      teamNumber: 1,
      name: "Team A",
      link: "existing-link",
    } as never;

    const results = await resolver.createTeams([input], false, user);

    expect(calculateSpy).not.toHaveBeenCalled();
    expect(results[0].alreadyExisted).toBe(true);
  });

  // T018: calculate called with correct input count
  it("T018: calculate() input count matches number of teams with player metadata", async () => {
    const dbClub = { id: CLUB_UUID, name: "Test club" } as unknown as Club;
    jest.spyOn(Club, "findByPk").mockResolvedValue(dbClub);
    let counter = 0;
    jest.spyOn(Team, "create").mockImplementation(
      () =>
        ({
          id: `team-${++counter}`,
          clubId: dbClub.id,
          type: SubEventTypeEnum.MX,
          setClub: jest.fn(),
          addPlayer: jest.fn(),
        }) as never
    );
    jest
      .spyOn(EventEntry, "findOrCreate")
      .mockImplementation(() =>
        Promise.resolve([{ id: `entry-${counter}`, meta: {}, save: jest.fn() } as never, true])
      );
    const calculateSpy = jest
      .spyOn(
        (resolver as unknown as { indexCalculationService: { calculate: jest.Mock } })
          .indexCalculationService,
        "calculate"
      )
      .mockResolvedValue([
        {
          _tag: "success",
          key: "entry-1",
          index: 5,
          contributingPlayers: [],
          missingPlayerCount: 0,
          resolvedPlayers: [],
        },
        {
          _tag: "success",
          key: "entry-3",
          index: 8,
          contributingPlayers: [],
          missingPlayerCount: 0,
          resolvedPlayers: [],
        },
      ] as never);

    const makeTeam = (n: number, withPlayers: boolean): TeamNewInput =>
      ({
        clubId: CLUB_UUID,
        season: 2026,
        type: SubEventTypeEnum.MX,
        teamNumber: n,
        name: `Team ${n}`,
        ...(withPlayers
          ? {
              entry: {
                subEventId: `se-${n}`,
                meta: { competition: { teamIndex: -1, players: [{ id: `p-${n}` }] } },
              },
            }
          : {}),
      }) as never;

    // 2 with players, 1 without — expect input count = 2
    await resolver.createTeams(
      [makeTeam(1, true), makeTeam(2, false), makeTeam(3, true)],
      false,
      user
    );

    expect(calculateSpy).toHaveBeenCalledTimes(1);
    const [inputs] = calculateSpy.mock.calls[0] as [IndexCalculationInput[]];
    expect(inputs).toHaveLength(2);
  });
});

describe("TeamsResolver.updateTeam", () => {
  let resolver: TeamsResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const userWithPermission = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  const stubClub = (id = "club-uuid") =>
    ({ id, name: "Test club", abbreviation: "TC" }) as unknown as Club;

  const stubDbTeam = (overrides: Partial<Team> = {}) => {
    const update = jest.fn().mockResolvedValue(undefined);
    const getPlayers = jest.fn().mockResolvedValue([]);
    const base = {
      id: "team-uuid",
      clubId: "club-uuid",
      teamNumber: 3,
      type: SubEventTypeEnum.M,
      season: 2026,
      name: "Test club 3H",
      abbreviation: "TC 3H",
      club: stubClub(),
      update,
      getPlayers,
      _update: update,
      _getPlayers: getPlayers,
      ...overrides,
    };
    (base as Record<string, unknown>)["toJSON"] = () => ({ ...base });
    return base as unknown as Team & { _update: jest.Mock; _getPlayers: jest.Mock };
  };

  const baseInput = (overrides: Partial<TeamUpdateInput> = {}): TeamUpdateInput =>
    ({
      id: "team-uuid",
      ...overrides,
    }) as TeamUpdateInput;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamsResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
        {
          provide: IndexCalculationService,
          useValue: {
            calculate: jest.fn().mockResolvedValue([]),
            calculateOne: jest.fn().mockResolvedValue({
              _tag: "success",
              key: "team-key",
              index: 0,
              contributingPlayers: [],
              missingPlayerCount: 0,
              resolvedPlayers: [],
            }),
          },
        },
        {
          provide: TeamAssociationService,
          useValue: teamAssociationServiceStub(),
        },
      ],
    }).compile();
    resolver = module.get<TeamsResolver>(TeamsResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  it("adds the club's new players to the list as added by hand (BAD-497)", async () => {
    const addPlayers = jest.fn().mockResolvedValue(undefined);
    const dbTeam = stubDbTeam({ addPlayers } as never);
    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
    const added = { id: "p-new" } as Player;
    jest.spyOn(Player, "findAll").mockResolvedValue([added]);

    await resolver.updateTeam(
      baseInput({ players: [{ id: "p-new" }] as never }),
      testPlayer(["club-uuid_edit:club"]) as unknown as Player
    );

    expect(addPlayers).toHaveBeenCalledWith([added], {
      through: { addedVia: TeamPlayerAddedVia.MANUAL, start: expect.any(Date) },
      transaction: mockTransaction,
    });
  });

  it("writes an audit entry for each player it removes from the list, in the same transaction (BAD-473)", async () => {
    const removePlayers = jest.fn().mockResolvedValue(undefined);
    const dbTeam = stubDbTeam({ removePlayers } as never);
    dbTeam._getPlayers.mockResolvedValue([{ id: "p-old" }, { id: "p-stays" }]);
    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
    const removed = { id: "p-old" } as Player;
    jest.spyOn(Player, "findAll").mockResolvedValue([removed]);
    const recordMany = jest.spyOn(AuditService, "recordMany").mockResolvedValue(undefined);
    const user = testPlayer(["club-uuid_edit:club"]) as unknown as Player;

    await resolver.updateTeam(baseInput({ players: [{ id: "p-stays" }] as never }), user);

    expect(removePlayers).toHaveBeenCalledWith([removed], { transaction: mockTransaction });
    expect(recordMany).toHaveBeenCalledWith(
      [
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Team",
          id: "team-uuid",
          before: { playerId: "p-old" },
        },
      ],
      mockTransaction
    );
  });

  it("adds a single player to the list as added by hand (BAD-497)", async () => {
    const addPlayer = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(Team, "findByPk").mockResolvedValue({ id: "team-uuid", addPlayer } as never);
    const player = { id: "p-new" } as Player;
    jest.spyOn(Player, "findByPk").mockResolvedValue(player);
    jest.spyOn(TeamPlayerMembership, "update").mockResolvedValue([0] as never);

    await resolver.addPlayerFromTeam("team-uuid", "p-new");

    expect(addPlayer).toHaveBeenCalledWith(player, {
      through: { addedVia: TeamPlayerAddedVia.MANUAL, start: expect.any(Date) },
    });
  });

  it("keeps the start of a player already on the list and marks them added by hand (BAD-497, F9)", async () => {
    const addPlayer = jest.fn();
    jest.spyOn(Team, "findByPk").mockResolvedValue({ id: "team-uuid", addPlayer } as never);
    jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p-lineup" } as Player);
    const update = jest.spyOn(TeamPlayerMembership, "update").mockResolvedValue([1] as never);

    await resolver.addPlayerFromTeam("team-uuid", "p-lineup");

    expect(update).toHaveBeenCalledWith(
      { addedVia: TeamPlayerAddedVia.MANUAL, end: null },
      { where: { teamId: "team-uuid", playerId: "p-lineup" } }
    );
    expect(update.mock.calls[0][0]).not.toHaveProperty("start");
    expect(addPlayer).not.toHaveBeenCalled();
  });

  describe("scope fields (BAD-469)", () => {
    const OTHER_CLUB = "11111111-2222-4333-8444-555555555555";
    const PLAYER = "22222222-3333-4444-8555-666666666666";
    const LOCATION = "33333333-4444-4555-8666-777777777777";
    const clubAdmin = () => testPlayer(["club-uuid_edit:club"]) as unknown as Player;

    const badInputField = async (promise: Promise<unknown>) => {
      const err = (await promise.then(
        () => undefined,
        (e: unknown) => e
      )) as GraphQLError;
      expect(err).toBeInstanceOf(GraphQLError);
      expect(err.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
      return err.extensions["field"];
    };

    it("refuses moving the team to another club for a club admin", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);

      await expect(
        badInputField(resolver.updateTeam(baseInput({ clubId: OTHER_CLUB }), clubAdmin()))
      ).resolves.toBe("clubId");
      expect(dbTeam._update).not.toHaveBeenCalled();
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });

    it("lets a global club admin move the team", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: OTHER_CLUB } as Club);

      await resolver.updateTeam(
        baseInput({ clubId: OTHER_CLUB }),
        testPlayer(["edit-any:club"]) as unknown as Player
      );
      expect(dbTeam._update).toHaveBeenCalledWith(
        expect.objectContaining({ clubId: OTHER_CLUB }),
        expect.anything()
      );
    });

    it("on a move, drops the captain and location sent back that do not belong to the new club", async () => {
      const dbTeam = stubDbTeam({ captainId: PLAYER, prefferedLocationId: LOCATION });
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: OTHER_CLUB } as Club);
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);
      jest
        .spyOn(Location, "findByPk")
        .mockResolvedValue({ id: LOCATION, clubId: "club-uuid" } as Location);

      await resolver.updateTeam(
        baseInput({ clubId: OTHER_CLUB, captainId: PLAYER, prefferedLocationId: LOCATION }),
        testPlayer(["edit-any:club"]) as unknown as Player
      );
      expect(dbTeam._update).toHaveBeenCalledWith(
        expect.objectContaining({ clubId: OTHER_CLUB, captainId: null, prefferedLocationId: null }),
        expect.anything()
      );
    });

    it("throws CLUB_NOT_FOUND when moving to an unknown club", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      jest.spyOn(Club, "findByPk").mockResolvedValue(null);

      await expect(
        resolver.updateTeam(
          baseInput({ clubId: OTHER_CLUB }),
          testPlayer(["edit-any:club"]) as unknown as Player
        )
      ).rejects.toMatchObject({ extensions: { code: ErrorCode.CLUB_NOT_FOUND } });
      expect(dbTeam._update).not.toHaveBeenCalled();
    });

    it("accepts the stored club sent back unchanged", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);

      await resolver.updateTeam(baseInput({ clubId: "club-uuid" }), clubAdmin());
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    });

    it("refuses a captain who is not a member of the club", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      const findMembership = jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);

      await expect(
        badInputField(resolver.updateTeam(baseInput({ captainId: PLAYER }), clubAdmin()))
      ).resolves.toBe("captainId");
      const where = findMembership.mock.calls[0][0]?.where as Record<string, unknown>;
      expect(where).toEqual(
        expect.objectContaining({ playerId: PLAYER, clubId: "club-uuid", confirmed: true })
      );
      // A membership that starts later (next season) counts; only ended ones do not.
      expect(where).not.toHaveProperty("start");
      expect(dbTeam._update).not.toHaveBeenCalled();
    });

    it("checks a new captain's membership against the team's season (BAD-482)", async () => {
      // In May 2027, for a team of 2027: a membership ending on 30 June does not count.
      jest.useFakeTimers({ now: new Date("2027-05-15T10:00:00Z") });
      const dbTeam = stubDbTeam({ season: 2027 });
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      const findMembership = jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);

      const field = await badInputField(
        resolver.updateTeam(baseInput({ captainId: PLAYER }), clubAdmin())
      );
      jest.useRealTimers();

      expect(field).toBe("captainId");
      const where = findMembership.mock.calls[0][0]?.where as Record<string | symbol, unknown>;
      expect(where[Op.or]).toEqual([
        { end: null },
        { end: { [Op.gt]: membershipCheckInstant(2027) } },
      ]);
    });

    it("accepts a captain who is a member of the club", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      jest
        .spyOn(ClubPlayerMembership, "findOne")
        .mockResolvedValue({ id: "membership" } as ClubPlayerMembership);

      await resolver.updateTeam(baseInput({ captainId: PLAYER }), clubAdmin());
      expect(dbTeam._update).toHaveBeenCalledWith(
        expect.objectContaining({ captainId: PLAYER }),
        expect.anything()
      );
    });

    it("does not check a captain sent back unchanged", async () => {
      const dbTeam = stubDbTeam({ captainId: PLAYER });
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      const findMembership = jest.spyOn(ClubPlayerMembership, "findOne");

      await resolver.updateTeam(baseInput({ captainId: PLAYER }), clubAdmin());
      expect(findMembership).not.toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    });

    it.each(["prefferedLocationId", "prefferedLocation2Id"] as const)(
      "refuses a %s of another club",
      async (field) => {
        const dbTeam = stubDbTeam();
        jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
        jest
          .spyOn(Location, "findByPk")
          .mockResolvedValue({ id: LOCATION, clubId: OTHER_CLUB } as Location);

        await expect(
          badInputField(resolver.updateTeam(baseInput({ [field]: LOCATION }), clubAdmin()))
        ).resolves.toBe(field);
        expect(dbTeam._update).not.toHaveBeenCalled();
      }
    );

    it("accepts a location of the team's club", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
      jest
        .spyOn(Location, "findByPk")
        .mockResolvedValue({ id: LOCATION, clubId: "club-uuid" } as Location);

      await resolver.updateTeam(baseInput({ prefferedLocationId: LOCATION }), clubAdmin());
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    });

    it("does not write the enrollment", async () => {
      const dbTeam = stubDbTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);

      await resolver.updateTeam(
        { ...baseInput({ name: "New" }), entry: {} } as TeamUpdateInput,
        clubAdmin()
      );
      const changes = dbTeam._update.mock.calls[0][0];
      expect(changes).toEqual(expect.objectContaining({ name: "New" }));
      expect(changes).not.toHaveProperty("entry");
    });
  });

  it("throws NotFoundException when team does not exist", async () => {
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(null);

    await expect(resolver.updateTeam(baseInput({ id: "missing" }), user)).rejects.toThrow(
      NotFoundException
    );

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("commits and returns team when a roster-only edit succeeds", async () => {
    const user = userWithPermission(true);
    const dbTeam = stubDbTeam({ teamNumber: 3 });

    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);

    const result = await resolver.updateTeam(baseInput({ season: 2026 }), user);

    expect(dbTeam._update).toHaveBeenCalled();
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    expect(mockTransaction.rollback).not.toHaveBeenCalled();
    expect(result).toBe(dbTeam);
  });

  it("does not throw when type changes", async () => {
    const user = userWithPermission(true);
    const dbTeam = stubDbTeam({ type: SubEventTypeEnum.M });

    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);

    const result = await resolver.updateTeam(baseInput({ type: SubEventTypeEnum.MX }), user);

    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    expect(result).toBe(dbTeam);
  });

  it("succeeds and does not call generateName (teamNumber is frozen)", async () => {
    const user = userWithPermission(true);
    const dbTeam = stubDbTeam();
    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
    const nameSpy = jest.spyOn(Team, "generateName");

    await resolver.updateTeam(baseInput({ season: 2027 }), user);

    // generateName must NOT be called — teamNumber is not changed by updateTeam
    expect(nameSpy).not.toHaveBeenCalled();
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("does not write teamNumber even when supplied in the input (FR-004)", async () => {
    // The TypeScript type no longer has teamNumber in TeamUpdateInput, so this
    // tests the runtime path as a belt-and-suspenders check.
    const user = userWithPermission(true);
    const dbTeam = stubDbTeam({ teamNumber: 3 });

    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);

    // Cast to bypass TypeScript since the field no longer exists on the type
    await resolver.updateTeam(baseInput() as TeamUpdateInput, user);

    // The team's teamNumber should remain 3 — not modified by updateTeam
    expect(dbTeam.teamNumber).toBe(3);
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("does not invoke Team.findOne (no conflict-check on teamNumber anymore)", async () => {
    const user = userWithPermission(true);
    const dbTeam = stubDbTeam({ teamNumber: 3 });

    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
    const findOneSpy = jest.spyOn(Team, "findOne");

    await resolver.updateTeam(baseInput(), user);

    // findOne was removed from updateTeam; it was only used for the conflict check
    expect(findOneSpy).not.toHaveBeenCalled();
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("rolls back transaction on unexpected error", async () => {
    const user = userWithPermission(true);
    const dbTeam = stubDbTeam();
    jest.spyOn(Team, "findByPk").mockResolvedValue(dbTeam);
    dbTeam._update.mockRejectedValue(new Error("DB exploded"));

    await expect(resolver.updateTeam(baseInput(), user)).rejects.toThrow("DB exploded");

    expect(mockTransaction.rollback).toHaveBeenCalled();
    expect(mockTransaction.commit).not.toHaveBeenCalled();
  });
});

describe("TeamsResolver.updatePlayerMetaForSubEvent", () => {
  let resolver: TeamsResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const TEAM_UUID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const SUBEVENT_UUID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  const PLAYER_UUID = "cccccccc-cccc-cccc-cccc-cccccccccccc";
  const ENTRY_UUID = "dddddddd-dddd-dddd-dddd-dddddddddddd";

  const stubTeam = (overrides: Partial<Team> = {}) =>
    ({
      id: TEAM_UUID,
      clubId: "club-uuid",
      type: SubEventTypeEnum.M,
      ...overrides,
    }) as unknown as Team;

  const stubEntry = () => {
    const save = jest.fn().mockResolvedValue(undefined);
    const changed = jest.fn();
    const entry = {
      id: ENTRY_UUID,
      meta: {
        competition: {
          teamIndex: -1,
          players: [{ id: PLAYER_UUID, single: 10, double: 10, mix: 10, gender: "M" }],
        },
      },
      save,
      changed,
      _save: save,
    };
    return entry as unknown as EventEntry & { _save: jest.Mock };
  };

  const stubPlayer = () => ({ id: PLAYER_UUID, gender: "M" }) as unknown as Player;

  const playerInput = (overrides: Partial<EntryCompetitionPlayersInputType> = {}) =>
    ({
      id: PLAYER_UUID,
      single: 7,
      double: 12,
      mix: 12,
      ...overrides,
    }) as EntryCompetitionPlayersInputType;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamsResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
        {
          provide: IndexCalculationService,
          useValue: {
            calculate: jest.fn().mockResolvedValue([]),
            calculateOne: jest.fn().mockResolvedValue({
              _tag: "success",
              key: "",
              index: 0,
              contributingPlayers: [],
              missingPlayerCount: 0,
              resolvedPlayers: [],
            }),
          },
        },
        { provide: TeamAssociationService, useValue: teamAssociationServiceStub() },
      ],
    }).compile();
    resolver = module.get<TeamsResolver>(TeamsResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  it("throws BadRequestException when player.id is missing", async () => {
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());

    await expect(
      resolver.updatePlayerMetaForSubEvent(
        TEAM_UUID,
        SUBEVENT_UUID,
        {} as EntryCompetitionPlayersInputType
      )
    ).rejects.toThrow(BadRequestException);

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("throws NotFoundException when team is missing", async () => {
    jest.spyOn(Team, "findByPk").mockResolvedValue(null);

    await expect(
      resolver.updatePlayerMetaForSubEvent(TEAM_UUID, SUBEVENT_UUID, playerInput())
    ).rejects.toThrow(NotFoundException);

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("throws NotFoundException when player is missing from DB", async () => {
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(null);

    await expect(
      resolver.updatePlayerMetaForSubEvent(TEAM_UUID, SUBEVENT_UUID, playerInput())
    ).rejects.toThrow(NotFoundException);

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("throws NotFoundException when entry is missing", async () => {
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(null);

    await expect(
      resolver.updatePlayerMetaForSubEvent(TEAM_UUID, SUBEVENT_UUID, playerInput())
    ).rejects.toThrow(NotFoundException);

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("throws BadRequestException when entry has no competition players", async () => {
    const emptyEntry = {
      id: ENTRY_UUID,
      meta: undefined,
      save: jest.fn(),
      changed: jest.fn(),
    } as unknown as EventEntry;
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(emptyEntry);

    await expect(
      resolver.updatePlayerMetaForSubEvent(TEAM_UUID, SUBEVENT_UUID, playerInput())
    ).rejects.toThrow(BadRequestException);

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("throws BadRequestException when player is not in the base", async () => {
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(stubEntry());

    await expect(
      resolver.updatePlayerMetaForSubEvent(
        TEAM_UUID,
        SUBEVENT_UUID,
        playerInput({ id: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee" })
      )
    ).rejects.toThrow(BadRequestException);

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  it("throws BadRequestException when team has no type set", async () => {
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam({ type: undefined }));
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(stubEntry());

    await expect(
      resolver.updatePlayerMetaForSubEvent(TEAM_UUID, SUBEVENT_UUID, playerInput())
    ).rejects.toThrow(BadRequestException);

    expect(mockTransaction.rollback).toHaveBeenCalled();
  });

  const indexService = () =>
    resolver["indexCalculationService"] as unknown as { calculateOne: jest.Mock };

  it("marks a changed level as a correction, recalculates the index, and commits", async () => {
    const entry = stubEntry();
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(entry);

    const result = await resolver.updatePlayerMetaForSubEvent(
      TEAM_UUID,
      SUBEVENT_UUID,
      playerInput({ single: 7, double: 10, mix: 10 })
    );

    const updated = entry.meta!.competition!.players.find((p) => p.id === PLAYER_UUID)!;
    expect([updated.single, updated.double, updated.mix]).toEqual([7, 10, 10]);
    // Only the changed level is a correction (BAD-401, S2-V18).
    expect(updated.levelSource).toEqual({ single: "correction" });
    // One base player: no index yet.
    expect(entry.meta!.competition!.teamIndex).toBeUndefined();
    expect(indexService().calculateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        players: [{ id: PLAYER_UUID }],
        subEventCompetitionId: SUBEVENT_UUID,
      }),
      expect.anything()
    );
    expect(entry._save).toHaveBeenCalledWith(expect.objectContaining({ hooks: false }));
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    expect(mockTransaction.rollback).not.toHaveBeenCalled();
    expect(result).toBe(entry);
  });

  it("marks nothing as a correction when the levels are saved unchanged", async () => {
    const entry = stubEntry();
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(entry);

    await resolver.updatePlayerMetaForSubEvent(
      TEAM_UUID,
      SUBEVENT_UUID,
      playerInput({ single: 10, double: 10, mix: 10, levelException: true })
    );

    const updated = entry.meta!.competition!.players.find((p) => p.id === PLAYER_UUID)!;
    expect(updated.levelSource).toEqual({});
    expect(updated.levelException).toBe(true);
  });

  it("fills a -1 from the enrollment ranking", async () => {
    const entry = stubEntry();
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(entry);
    indexService().calculateOne.mockResolvedValueOnce({
      _tag: "success",
      key: ENTRY_UUID,
      index: null,
      contributingPlayers: [],
      missingPlayerCount: 0,
      resolvedPlayers: [{ id: PLAYER_UUID, gender: "M", single: 8, double: 8, mix: 9 }],
    });

    await resolver.updatePlayerMetaForSubEvent(
      TEAM_UUID,
      SUBEVENT_UUID,
      playerInput({ single: 6, double: -1, mix: 10 })
    );

    const updated = entry.meta!.competition!.players.find((p) => p.id === PLAYER_UUID)!;
    expect([updated.single, updated.double, updated.mix]).toEqual([6, 8, 10]);
    expect(updated.levelSource).toEqual({ single: "correction", double: "ranking" });
  });

  it("still saves the correction when the enrollment levels cannot be looked up", async () => {
    // For example a base player that no longer exists in Badman.
    const entry = stubEntry();
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(entry);
    indexService().calculateOne.mockResolvedValueOnce({
      _tag: "failure",
      error: { code: "PLAYER_NOT_FOUND", message: "gone", playerIds: ["other"] },
    });

    await resolver.updatePlayerMetaForSubEvent(
      TEAM_UUID,
      SUBEVENT_UUID,
      playerInput({ single: 7, double: 10, mix: 10 })
    );

    const updated = entry.meta!.competition!.players.find((p) => p.id === PLAYER_UUID)!;
    expect(updated.single).toBe(7);
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("rolls back and rethrows on unexpected save error", async () => {
    const entry = stubEntry();
    entry._save.mockRejectedValue(new Error("DB exploded"));
    jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
    jest.spyOn(Player, "findByPk").mockResolvedValue(stubPlayer());
    jest.spyOn(EventEntry, "findOne").mockResolvedValue(entry);

    await expect(
      resolver.updatePlayerMetaForSubEvent(TEAM_UUID, SUBEVENT_UUID, playerInput())
    ).rejects.toThrow("DB exploded");

    expect(mockTransaction.rollback).toHaveBeenCalled();
    expect(mockTransaction.commit).not.toHaveBeenCalled();
  });
});

describe("TeamsResolver — declared authorization (BAD-468)", () => {
  afterEach(() => jest.restoreAllMocks());

  const TEAM_1 = "44444444-5555-4666-8777-999999999999";

  it("updateTeamPlayerMembership: a team id that is not a UUID is not looked up (no INTERNAL_ERROR)", async () => {
    const findByPk = jest.spyOn(Team, "findByPk");
    const args = { teamId: "some-team-slug", playerId: "player-1", membershipType: "REGULAR" };

    await expect(
      authorizationOutcome(TeamsResolver, "updateTeamPlayerMembership", {
        args,
        user: testPlayer(["club-1_edit:team"]),
      })
    ).resolves.toBe("PERMISSION_DENIED");
    expect(findByPk).not.toHaveBeenCalled();
  });

  it("updateTeamPlayerMembership: edit:team in the team's club, or edit-any:club", async () => {
    jest
      .spyOn(Team, "findByPk")
      .mockResolvedValue({ id: TEAM_1, clubId: "club-1" } as unknown as Team);
    const args = { teamId: TEAM_1, playerId: "player-1", membershipType: "REGULAR" };

    await expect(
      authorizationOutcome(TeamsResolver, "updateTeamPlayerMembership", { args })
    ).resolves.toBe("UNAUTHENTICATED");
    await expect(
      authorizationOutcome(TeamsResolver, "updateTeamPlayerMembership", {
        args,
        user: testPlayer(["club-2_edit:team"]),
      })
    ).resolves.toBe("PERMISSION_DENIED");
    await expect(
      authorizationOutcome(TeamsResolver, "updateTeamPlayerMembership", {
        args,
        user: testPlayer(["club-1_edit:team"]),
      })
    ).resolves.toBe("allowed");
    await expect(
      authorizationOutcome(TeamsResolver, "updateTeamPlayerMembership", {
        args,
        user: testPlayer(["edit-any:club"]),
      })
    ).resolves.toBe("allowed");
  });
});

describe("TeamsResolver — scope operations (BAD-469)", () => {
  const TEAM = "44444444-5555-4666-8777-888888888888";
  const OTHER_CLUB = "11111111-2222-4333-8444-555555555555";
  const PLAYER = "22222222-3333-4444-8555-666666666666";
  const LOCATION = "33333333-4444-4555-8666-777777777777";
  let resolver: TeamsResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const stubTeam = (overrides: Partial<Team> = {}) =>
    ({
      id: TEAM,
      clubId: CLUB_UUID,
      season: 2027,
      update: jest.fn().mockResolvedValue(undefined),
      setPrefferedLocation: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    }) as unknown as Team & { update: jest.Mock; setPrefferedLocation: jest.Mock };

  const errorOf = async (promise: Promise<unknown>) =>
    (await promise.then(
      () => undefined,
      (e: unknown) => e
    )) as GraphQLError;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamsResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
        { provide: IndexCalculationService, useValue: {} },
        { provide: TeamAssociationService, useValue: teamAssociationServiceStub() },
      ],
    }).compile();
    resolver = module.get<TeamsResolver>(TeamsResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("authorization", () => {
    beforeEach(() => {
      jest
        .spyOn(Team, "findByPk")
        .mockResolvedValue({ id: TEAM, clubId: CLUB_UUID } as unknown as Team);
    });
    const outcome = (method: keyof TeamsResolver, args: object, perms?: string[]) =>
      authorizationOutcome(TeamsResolver, method, {
        args,
        user: perms ? testPlayer(perms) : undefined,
      });

    it("updateTeam: club admin of the stored team club, or edit-any:club", async () => {
      // The clubId in the input does not decide: the stored club does.
      const args = { data: { id: TEAM, clubId: OTHER_CLUB } };
      await expect(outcome("updateTeam", args)).resolves.toBe("UNAUTHENTICATED");
      await expect(outcome("updateTeam", args, [`${OTHER_CLUB}_edit:club`])).resolves.toBe(
        "PERMISSION_DENIED"
      );
      await expect(outcome("updateTeam", args, [`${CLUB_UUID}_edit:club`])).resolves.toBe(
        "allowed"
      );
      await expect(outcome("updateTeam", args, ["edit-any:club"])).resolves.toBe("allowed");
    });

    it("moveTeamToClub: edit-any:club only", async () => {
      const args = { teamId: TEAM, clubId: OTHER_CLUB };
      await expect(
        outcome("moveTeamToClub", args, [`${CLUB_UUID}_edit:club`, `${OTHER_CLUB}_edit:club`])
      ).resolves.toBe("PERMISSION_DENIED");
      await expect(outcome("moveTeamToClub", args, ["edit-any:club"])).resolves.toBe("allowed");
    });

    it("setTeamCaptain: club admin of the team's club, or edit-any:club", async () => {
      const args = { teamId: TEAM, playerId: PLAYER };
      await expect(outcome("setTeamCaptain", args, [`${OTHER_CLUB}_edit:club`])).resolves.toBe(
        "PERMISSION_DENIED"
      );
      await expect(outcome("setTeamCaptain", args, [`${CLUB_UUID}_edit:club`])).resolves.toBe(
        "allowed"
      );
      await expect(outcome("setTeamCaptain", args, ["edit-any:club"])).resolves.toBe("allowed");
    });

    it("addLocationFromTeam: edit:team in the team's club, or edit-any:club", async () => {
      const args = { teamId: TEAM, locationId: LOCATION };
      await expect(outcome("addLocationFromTeam", args, [`${OTHER_CLUB}_edit:team`])).resolves.toBe(
        "PERMISSION_DENIED"
      );
      await expect(outcome("addLocationFromTeam", args, [`${CLUB_UUID}_edit:team`])).resolves.toBe(
        "allowed"
      );
    });
  });

  describe("moveTeamToClub", () => {
    it("moves the team and drops the captain and locations of the old club", async () => {
      const team = stubTeam({ captainId: PLAYER, prefferedLocationId: LOCATION });
      jest.spyOn(Team, "findByPk").mockResolvedValue(team);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: OTHER_CLUB } as Club);
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);
      jest
        .spyOn(Location, "findByPk")
        .mockResolvedValue({ id: LOCATION, clubId: CLUB_UUID } as Location);

      await resolver.moveTeamToClub(TEAM, OTHER_CLUB);

      expect(team.update).toHaveBeenCalledWith(
        { clubId: OTHER_CLUB, captainId: null, prefferedLocationId: null },
        expect.anything()
      );
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    });

    it("keeps a captain who is also a member of the new club", async () => {
      const team = stubTeam({ captainId: PLAYER });
      jest.spyOn(Team, "findByPk").mockResolvedValue(team);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: OTHER_CLUB } as Club);
      jest
        .spyOn(ClubPlayerMembership, "findOne")
        .mockResolvedValue({ id: "m" } as ClubPlayerMembership);

      await resolver.moveTeamToClub(TEAM, OTHER_CLUB);
      expect(team.update).toHaveBeenCalledWith({ clubId: OTHER_CLUB }, expect.anything());
    });

    it("throws CLUB_NOT_FOUND for an unknown club", async () => {
      jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
      jest.spyOn(Club, "findByPk").mockResolvedValue(null);

      const err = await errorOf(resolver.moveTeamToClub(TEAM, OTHER_CLUB));
      expect(err.extensions["code"]).toBe(ErrorCode.CLUB_NOT_FOUND);
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("refuses an id that is not a UUID", async () => {
      const err = await errorOf(resolver.moveTeamToClub(TEAM, "not-a-uuid"));
      expect(err.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
    });
  });

  describe("setTeamCaptain", () => {
    it("sets a member of the team's club as captain", async () => {
      const team = stubTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(team);
      jest
        .spyOn(ClubPlayerMembership, "findOne")
        .mockResolvedValue({ id: "m" } as ClubPlayerMembership);

      await resolver.setTeamCaptain(TEAM, PLAYER);
      expect(team.update).toHaveBeenCalledWith({ captainId: PLAYER }, expect.anything());
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    });

    it("refuses ids that are not UUIDs", async () => {
      const err = await errorOf(resolver.setTeamCaptain("not-a-uuid", PLAYER));
      expect(err.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
    });

    it("checks the membership against the team's season", async () => {
      // In May 2027, for a team of 2027: a membership ending on 30 June does not count.
      jest.useFakeTimers({ now: new Date("2027-05-15T10:00:00Z") });
      jest.spyOn(Team, "findByPk").mockResolvedValue(stubTeam());
      const findMembership = jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);

      await errorOf(resolver.setTeamCaptain(TEAM, PLAYER));
      jest.useRealTimers();

      const where = findMembership.mock.calls[0][0]?.where as Record<string | symbol, unknown>;
      expect(where[Op.or]).toEqual([
        { end: null },
        { end: { [Op.gt]: membershipCheckInstant(2027) } },
      ]);
    });

    it("refuses a player who is not a member", async () => {
      const team = stubTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(team);
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);

      const err = await errorOf(resolver.setTeamCaptain(TEAM, PLAYER));
      expect(err.extensions).toEqual(
        expect.objectContaining({ code: ErrorCode.BAD_USER_INPUT, field: "playerId" })
      );
      expect(team.update).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });

  describe("addLocationFromTeam", () => {
    it("refuses a location of another club", async () => {
      const team = stubTeam();
      jest.spyOn(Team, "findByPk").mockResolvedValue(team);
      jest
        .spyOn(Location, "findByPk")
        .mockResolvedValue({ id: LOCATION, clubId: OTHER_CLUB } as Location);

      const err = await errorOf(resolver.addLocationFromTeam(TEAM, LOCATION));
      expect(err.extensions).toEqual(
        expect.objectContaining({ code: ErrorCode.BAD_USER_INPUT, field: "locationId" })
      );
      expect(team.setPrefferedLocation).not.toHaveBeenCalled();
    });

    it("links a location of the team's club", async () => {
      const team = stubTeam();
      const location = { id: LOCATION, clubId: CLUB_UUID } as Location;
      jest.spyOn(Team, "findByPk").mockResolvedValue(team);
      jest.spyOn(Location, "findByPk").mockResolvedValue(location);

      await expect(resolver.addLocationFromTeam(TEAM, LOCATION)).resolves.toBe(team);
      expect(team.setPrefferedLocation).toHaveBeenCalledWith(location);
    });
  });
});

// Soft delete (BAD-475): a team with encounters is marked deleted; its encounters, entries and
// memberships stay, so HAS_HISTORY (BAD-472) no longer applies.
describe("TeamsResolver soft deletes teams (BAD-475)", () => {
  let resolver: TeamsResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };
  const user = {
    id: "user-uuid",
    hasAnyPermission: jest.fn().mockResolvedValue(true),
  } as unknown as Player;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TeamsResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
        { provide: IndexCalculationService, useValue: {} },
        { provide: TeamAssociationService, useValue: teamAssociationServiceStub() },
      ],
    }).compile();
    resolver = module.get<TeamsResolver>(TeamsResolver);
    jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
    recordMany = jest.spyOn(AuditService, "recordMany").mockResolvedValue(undefined);
    findEncounters = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([]);
    findEntries = jest.spyOn(EventEntry, "findAll").mockResolvedValue([]);
    destroyEntries = jest.spyOn(EventEntry, "destroy").mockResolvedValue(0);
  });

  let recordMany: jest.SpyInstance;
  let findEncounters: jest.SpyInstance;
  let findEntries: jest.SpyInstance;
  let destroyEntries: jest.SpyInstance;

  afterEach(() => jest.restoreAllMocks());

  const entry = (id: string, teamId: string) =>
    ({ id, teamId, subEventId: "sub-1", drawId: null, entryType: "competition" }) as EventEntry;

  const softDeleted = (ids: string[]) => [
    { deletedAt: expect.any(Date), deletedById: "user-uuid" },
    { where: { id: ids }, transaction: mockTransaction, hooks: false },
  ];

  it("deleteTeam marks the team deleted, also when it has encounters", async () => {
    const team = { id: "team-1", clubId: CLUB_UUID, destroy: jest.fn() } as unknown as Team;
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    const update = jest.spyOn(Team, "update").mockResolvedValue([1] as never);

    await expect(resolver.deleteTeam("team-1" as unknown as number, user)).resolves.toBe(true);

    expect(update).toHaveBeenCalledWith(...softDeleted(["team-1"]));
    expect(team.destroy).not.toHaveBeenCalled();
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("deleteTeams marks the club's teams of the season deleted", async () => {
    jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB_UUID } as Club);
    jest.spyOn(Team, "findAll").mockResolvedValue([{ id: "team-1" }, { id: "team-2" }] as Team[]);
    const update = jest.spyOn(Team, "update").mockResolvedValue([2] as never);

    await expect(resolver.deleteTeams(CLUB_UUID, 2026, user)).resolves.toBe(true);

    expect(update).toHaveBeenCalledWith(...softDeleted(["team-1", "team-2"]));
    expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
  });

  it("deleteTeam of a team without encounters withdraws its entries, recorded on the team", async () => {
    jest
      .spyOn(Team, "findByPk")
      .mockResolvedValue({ id: "team-1", clubId: CLUB_UUID } as unknown as Team);
    jest.spyOn(Team, "update").mockResolvedValue([1] as never);
    findEntries.mockResolvedValue([entry("entry-1", "team-1")]);

    await expect(resolver.deleteTeam("team-1" as unknown as number, user)).resolves.toBe(true);

    expect(findEncounters).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { [Op.or]: [{ homeTeamId: ["team-1"] }, { awayTeamId: ["team-1"] }] },
        transaction: mockTransaction,
      })
    );
    expect(findEntries).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ["team-1"] }, transaction: mockTransaction })
    );
    expect(destroyEntries).toHaveBeenCalledWith({
      where: { id: ["entry-1"] },
      transaction: mockTransaction,
    });
    expect(recordMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          action: LoggingAction.RecordDeleted,
          actorId: "user-uuid",
          entity: "Team",
          id: "team-1",
          before: {
            entryId: "entry-1",
            subEventId: "sub-1",
            drawId: null,
            entryType: "competition",
          },
        }),
      ],
      mockTransaction
    );
  });

  it("deleteTeam of a team with encounters keeps its entries as history", async () => {
    jest
      .spyOn(Team, "findByPk")
      .mockResolvedValue({ id: "team-1", clubId: CLUB_UUID } as unknown as Team);
    jest.spyOn(Team, "update").mockResolvedValue([1] as never);
    findEncounters.mockResolvedValue([{ homeTeamId: "team-1", awayTeamId: "team-9" }]);

    await expect(resolver.deleteTeam("team-1" as unknown as number, user)).resolves.toBe(true);

    expect(findEntries).not.toHaveBeenCalled();
    expect(destroyEntries).not.toHaveBeenCalled();
  });

  it("deleteTeams withdraws only the entries of the teams without encounters", async () => {
    jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB_UUID } as Club);
    jest.spyOn(Team, "findAll").mockResolvedValue([{ id: "team-1" }, { id: "team-2" }] as Team[]);
    jest.spyOn(Team, "update").mockResolvedValue([2] as never);
    findEncounters.mockResolvedValue([{ homeTeamId: "team-9", awayTeamId: "team-2" }]);
    findEntries.mockResolvedValue([entry("entry-1", "team-1")]);

    await expect(resolver.deleteTeams(CLUB_UUID, 2026, user)).resolves.toBe(true);

    expect(findEntries).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: ["team-1"] } })
    );
    expect(destroyEntries).toHaveBeenCalledWith({
      where: { id: ["entry-1"] },
      transaction: mockTransaction,
    });
  });

  it("deleteTeam rolls back on an error", async () => {
    jest
      .spyOn(Team, "findByPk")
      .mockResolvedValue({ id: "team-1", clubId: CLUB_UUID } as unknown as Team);
    jest.spyOn(Team, "update").mockRejectedValue(new Error("connection lost"));

    await expect(resolver.deleteTeam("team-1" as unknown as number, user)).rejects.toThrow(
      "connection lost"
    );
    expect(mockTransaction.rollback).toHaveBeenCalledTimes(1);
    expect(mockTransaction.commit).not.toHaveBeenCalled();
  });
});

describe("TeamsResolver authorization (declared policies, BAD-474)", () => {
  const TEAM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

  beforeEach(() => {
    jest.spyOn(Team, "findByPk").mockResolvedValue({ id: TEAM, clubId: CLUB_UUID } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  const outcome = (method: keyof TeamsResolver & string, args: unknown, permissions?: string[]) =>
    authorizationOutcome(TeamsResolver, method, {
      args,
      user: permissions ? testPlayer(permissions) : undefined,
    });

  it.each([
    ["deleteTeams", { clubId: CLUB_UUID, season: 2026 }, "edit:club"],
    ["deleteTeam", { id: TEAM }, "edit:club"],
    ["addPlayerFromTeam", { teamId: TEAM, playerId: "p" }, "edit:team"],
    ["removePlayerFromTeam", { teamId: TEAM, playerId: "p" }, "edit:team"],
    ["removeLocationFromTeam", { teamId: TEAM, locationId: "l" }, "edit:team"],
  ] as const)("%s needs %s of the team's club, or edit-any:club", async (method, args, claim) => {
    await expect(outcome(method, args)).resolves.toBe("UNAUTHENTICATED");
    await expect(outcome(method, args, [])).resolves.toBe("PERMISSION_DENIED");
    await expect(outcome(method, args, [`other-club_${claim}`, claim])).resolves.toBe(
      "PERMISSION_DENIED"
    );
    await expect(outcome(method, args, [`${CLUB_UUID}_${claim}`])).resolves.toBe("allowed");
    await expect(outcome(method, args, ["edit-any:club"])).resolves.toBe("allowed");
  });

  it.each([
    "removeBasePlayerForSubEvent",
    "addBasePlayerForSubEvent",
    "updatePlayerMetaForSubEvent",
  ] as const)("%s needs change-base:team or edit-any:club", async (method) => {
    const args = { teamId: TEAM, playerId: "p", subEventId: "s" };
    await expect(outcome(method, args)).resolves.toBe("UNAUTHENTICATED");
    await expect(outcome(method, args, [`${CLUB_UUID}_edit:team`])).resolves.toBe(
      "PERMISSION_DENIED"
    );
    await expect(outcome(method, args, ["change-base:team"])).resolves.toBe("allowed");
    await expect(outcome(method, args, ["edit-any:club"])).resolves.toBe("allowed");
  });

  it.each(["createTeam", "createTeams"] as const)(
    "%s needs a login; the club permission is checked inside",
    async (method) => {
      await expect(outcome(method, {})).resolves.toBe("UNAUTHENTICATED");
      await expect(outcome(method, {}, [])).resolves.toBe("allowed");
    }
  );
});

describe("TeamsResolver phone and email visibility", () => {
  const resolver = Object.create(TeamsResolver.prototype) as TeamsResolver;
  const team = { clubId: CLUB_UUID, phone: "0123", email: "team@example.org" } as Team;

  it.each([
    [[], null],
    [["other-club_details:team", "details:team"], null],
    [[`${CLUB_UUID}_details:team`], "visible"],
    [["details-any:team"], "visible"],
  ] as const)("with %j: %s", async (permissions, expected) => {
    const user = testPlayer([...permissions]) as unknown as Player;
    await expect(resolver.phone(user, team)).resolves.toBe(expected ? "0123" : null);
    await expect(resolver.email(user, team)).resolves.toBe(expected ? "team@example.org" : null);
  });
});
