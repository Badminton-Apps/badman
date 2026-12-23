import { Test, TestingModule } from "@nestjs/testing";
import { GraphQLError } from "graphql";
import { EventEntry, Player, SubEventCompetition, Team } from "@badman/backend-database";
import { IndexCalculationService } from "@badman/backend-enrollment";
import { EnrollmentEntryService } from "./enrollment-entry.service";

const mockIndexCalculationService = {
  calculateOne: jest.fn().mockResolvedValue({
    _tag: "success",
    key: "entry-uuid",
    index: 76,
    contributingPlayers: [],
    missingPlayerCount: 0,
    resolvedPlayers: [
      { id: "p1", gender: "M", single: 8, double: 7, mix: 6 },
      { id: "p2", gender: "F", single: 9, double: 8, mix: 7 },
    ],
  }),
};

describe("EnrollmentEntryService.createEntry", () => {
  let service: EnrollmentEntryService;

  const fakeTransaction = {} as never;

  const userWithPermission = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  const userMatchingPerms = (matching: string[]) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest
        .fn()
        .mockImplementation(async (requested: string[]) =>
          requested.some((p) => matching.includes(p))
        ),
    }) as unknown as Player;

  const stubSubEvent = (overrides?: Partial<{ season: number }>) => {
    const addEventEntry = jest.fn().mockResolvedValue(undefined);
    return {
      eventCompetition: { season: overrides?.season ?? 2026 },
      addEventEntry,
      _addEventEntry: addEventEntry,
    } as unknown as SubEventCompetition & {
      addEventEntry: jest.Mock;
      _addEventEntry: jest.Mock;
    };
  };

  const stubEntry = (overrides?: { subEventId?: string; meta?: object }) => {
    const save = jest.fn().mockResolvedValue(undefined);
    const entry = {
      id: "entry-uuid",
      subEventId: overrides?.subEventId ?? null,
      meta: overrides?.meta ?? undefined,
      save,
      _save: save,
    };
    return entry as unknown as EventEntry & { _save: jest.Mock };
  };

  const stubTeam = (overrides?: {
    season?: number;
    clubId?: string;
    existingEntry?: EventEntry | null;
  }) => {
    const existingEntry = overrides?.existingEntry === undefined ? null : overrides.existingEntry;
    const getEntry = jest.fn().mockResolvedValue(existingEntry);
    const setEntry = jest.fn().mockResolvedValue(undefined);
    return {
      id: "team-uuid",
      type: "MX",
      season: overrides?.season ?? 2026,
      clubId: overrides?.clubId ?? "club-uuid",
      getEntry,
      setEntry,
      _getEntry: getEntry,
      _setEntry: setEntry,
    } as unknown as Team & { _getEntry: jest.Mock; _setEntry: jest.Mock };
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EnrollmentEntryService,
        { provide: IndexCalculationService, useValue: mockIndexCalculationService },
      ],
    }).compile();
    service = module.get<EnrollmentEntryService>(EnrollmentEntryService);
  });

  afterEach(() => jest.restoreAllMocks());

  it("throws TEAM_NOT_FOUND when the team is missing", async () => {
    jest.spyOn(Team, "findByPk").mockResolvedValue(null);

    const user = userWithPermission(true);
    await expect(
      service.createEntry({
        teamId: "missing",
        subEventId: "se-uuid",
        basePlayers: [],
        transaction: fakeTransaction,
        user,
      })
    ).rejects.toThrow(GraphQLError);

    try {
      await service.createEntry({
        teamId: "missing",
        subEventId: "se-uuid",
        basePlayers: [],
        transaction: fakeTransaction,
        user,
      });
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("TEAM_NOT_FOUND");
      expect(e.extensions["teamId"]).toBe("missing");
    }
  });

  it("throws PERMISSION_DENIED when the user holds none of the accepted permissions", async () => {
    const team = stubTeam();
    const user = userWithPermission(false);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);

    try {
      await service.createEntry({
        teamId: team.id,
        subEventId: "se-uuid",
        basePlayers: [],
        transaction: fakeTransaction,
        user,
      });
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("PERMISSION_DENIED");
      expect(e.extensions["userId"]).toBe("user-uuid");
    }

    expect(user.hasAnyPermission).toHaveBeenCalledWith([
      "edit:competition",
      `${team.clubId}_edit:club`,
      "edit-any:club",
    ]);
  });

  it("succeeds when the user has only the team's club-scoped edit:club permission", async () => {
    const team = stubTeam({ clubId: "my-club" });
    const user = userMatchingPerms([`my-club_edit:club`]);
    const subEvent = stubSubEvent({ season: 2026 });

    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);
    jest.spyOn(EventEntry, "create").mockResolvedValue({} as unknown as EventEntry);

    const result = await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: [],
      transaction: fakeTransaction,
      user,
    });

    expect(result.alreadyExisted).toBe(false);
  });

  it("throws SUB_EVENT_NOT_FOUND when the sub-event is missing", async () => {
    const team = stubTeam();
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(null);

    try {
      await service.createEntry({
        teamId: team.id,
        subEventId: "missing-se",
        basePlayers: [],
        transaction: fakeTransaction,
        user,
      });
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("SUB_EVENT_NOT_FOUND");
      expect(e.extensions["subEventId"]).toBe("missing-se");
    }
  });

  it("throws SEASON_MISMATCH with both seasons in extensions when seasons differ", async () => {
    const team = stubTeam({ season: 2026 });
    const subEvent = stubSubEvent({ season: 2025 });
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);

    try {
      await service.createEntry({
        teamId: team.id,
        subEventId: "se-uuid",
        basePlayers: [],
        transaction: fakeTransaction,
        user,
      });
      fail("expected throw");
    } catch (err) {
      const e = err as GraphQLError;
      expect(e.extensions["code"]).toBe("SEASON_MISMATCH");
      expect(e.extensions["teamSeason"]).toBe(2026);
      expect(e.extensions["competitionSeason"]).toBe(2025);
    }
  });

  it("is idempotent when the existing entry already points to the requested sub-event", async () => {
    const existingEntry = stubEntry({ subEventId: "se-uuid" });
    const team = stubTeam({ existingEntry });
    const subEvent = stubSubEvent();
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);

    const result = await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: [],
      transaction: fakeTransaction,
      user,
    });

    expect(result.alreadyExisted).toBe(true);
    expect((team as unknown as { _setEntry: jest.Mock })._setEntry).not.toHaveBeenCalled();
    expect(
      (subEvent as unknown as { _addEventEntry: jest.Mock })._addEventEntry
    ).not.toHaveBeenCalled();
  });

  it("creates a fresh entry on a new enrollment", async () => {
    const team = stubTeam();
    const subEvent = stubSubEvent();
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);
    jest.spyOn(EventEntry, "create").mockResolvedValue(stubEntry());

    const result = await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: [],
      transaction: fakeTransaction,
      user,
    });

    expect(result.alreadyExisted).toBe(false);
    expect(
      (subEvent as unknown as { _addEventEntry: jest.Mock })._addEventEntry
    ).toHaveBeenCalled();
  });

  it("reuses an existing entry when the team already has one pointing to a different sub-event", async () => {
    const existingEntry = stubEntry({ subEventId: "old-se" });
    const team = stubTeam({ existingEntry });
    const subEvent = stubSubEvent();
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);

    const result = await service.createEntry({
      teamId: team.id,
      subEventId: "new-se",
      basePlayers: [],
      transaction: fakeTransaction,
      user,
    });

    expect(result.alreadyExisted).toBe(false);
    expect((team as unknown as { _setEntry: jest.Mock })._setEntry).toHaveBeenCalledWith(
      existingEntry,
      expect.any(Object)
    );
  });

  it("writes enriched meta.competition.players on a new entry", async () => {
    const createdEntry = stubEntry();
    const team = stubTeam();
    const subEvent = stubSubEvent();
    const user = userWithPermission(true);
    jest.spyOn(EventEntry, "create").mockResolvedValue(createdEntry);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);

    await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: ["p1", "p2"],
      transaction: fakeTransaction,
      user,
    });

    expect(mockIndexCalculationService.calculateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        players: [{ id: "p1" }, { id: "p2" }],
        subEventCompetitionId: "se-uuid",
      }),
      expect.any(Object)
    );
    expect(createdEntry.meta).toMatchObject({
      competition: {
        // Two base players: no index until there are four (BAD-401).
        teamIndex: undefined,
        players: [
          {
            id: "p1",
            gender: "M",
            single: 8,
            double: 7,
            mix: 6,
            levelException: false,
            levelExceptionRequested: false,
            levelSource: { single: "ranking", double: "ranking", mix: "ranking" },
          },
          {
            id: "p2",
            gender: "F",
            single: 9,
            double: 8,
            mix: 7,
            levelException: false,
            levelExceptionRequested: false,
          },
        ],
      },
    });
    expect(createdEntry._save).toHaveBeenCalled();
  });

  it("creates entry without calling index service when basePlayers is empty", async () => {
    const team = stubTeam();
    const subEvent = stubSubEvent();
    const user = userWithPermission(true);
    jest.spyOn(EventEntry, "create").mockResolvedValue(stubEntry());
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);

    await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: [],
      transaction: fakeTransaction,
      user,
    });

    expect(mockIndexCalculationService.calculateOne).not.toHaveBeenCalled();
  });

  it("updates meta.competition.players on an existing entry when basePlayers provided", async () => {
    const existingEntry = stubEntry({ subEventId: "se-uuid" });
    const team = stubTeam({ existingEntry });
    const subEvent = stubSubEvent();
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);

    await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: ["p1", "p2"],
      transaction: fakeTransaction,
      user,
    });

    expect(existingEntry.meta).toMatchObject({
      competition: {
        players: expect.arrayContaining([
          expect.objectContaining({ id: "p1" }),
          expect.objectContaining({ id: "p2" }),
        ]),
      },
    });
    expect(existingEntry._save).toHaveBeenCalled();
  });

  it("keeps a correction and the exception flags on a re-submit (BAD-401, S2-V18)", async () => {
    const existingEntry = stubEntry({
      subEventId: "se-uuid",
      meta: {
        competition: {
          players: [
            {
              id: "p1",
              single: 5,
              double: 5,
              mix: 5,
              levelSource: { single: "correction", double: "correction", mix: "correction" },
              levelException: true,
              levelExceptionReason: "granted",
            },
            {
              id: "p2",
              single: 11,
              double: 11,
              mix: 11,
              levelSource: { single: "ranking", double: "ranking", mix: "ranking" },
            },
          ],
        },
      },
    });
    const team = stubTeam({ existingEntry });
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(stubSubEvent());

    await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: ["p1", "p2"],
      transaction: fakeTransaction,
      user: userWithPermission(true),
    });

    const [p1, p2] = existingEntry.meta!.competition!.players;
    expect(p1).toMatchObject({
      single: 5,
      double: 5,
      mix: 5,
      levelSource: { single: "correction", double: "correction", mix: "correction" },
      levelException: true,
      levelExceptionReason: "granted",
    });
    // Levels from the ranking are refreshed.
    expect(p2).toMatchObject({
      single: 9,
      double: 8,
      mix: 7,
      levelSource: { single: "ranking", double: "ranking", mix: "ranking" },
    });
  });

  it("calculates the team index once there are four base players", async () => {
    mockIndexCalculationService.calculateOne.mockResolvedValueOnce({
      _tag: "success",
      key: "entry-uuid",
      index: 0,
      contributingPlayers: [],
      missingPlayerCount: 0,
      resolvedPlayers: [
        { id: "p1", gender: "M", single: 8, double: 7, mix: 6 },
        { id: "p2", gender: "M", single: 8, double: 7, mix: 6 },
        { id: "p3", gender: "F", single: 9, double: 8, mix: 7 },
        { id: "p4", gender: "F", single: 9, double: 8, mix: 7 },
      ],
    });
    const createdEntry = stubEntry();
    const team = stubTeam();
    jest.spyOn(EventEntry, "create").mockResolvedValue(createdEntry);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(stubSubEvent());

    await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: ["p1", "p2", "p3", "p4"],
      transaction: fakeTransaction,
      user: userWithPermission(true),
    });

    // 2 × (8+7+6) + 2 × (9+8+7)
    expect(createdEntry.meta!.competition!.teamIndex).toBe(90);
  });

  it("does not call entry.save when basePlayers is empty on an existing entry", async () => {
    const existingEntry = stubEntry({ subEventId: "se-uuid" });
    const team = stubTeam({ existingEntry });
    const subEvent = stubSubEvent();
    const user = userWithPermission(true);
    jest.spyOn(Team, "findByPk").mockResolvedValue(team);
    jest.spyOn(SubEventCompetition, "findByPk").mockResolvedValue(subEvent);

    await service.createEntry({
      teamId: team.id,
      subEventId: "se-uuid",
      basePlayers: [],
      transaction: fakeTransaction,
      user,
    });

    expect(existingEntry._save).not.toHaveBeenCalled();
  });
});
