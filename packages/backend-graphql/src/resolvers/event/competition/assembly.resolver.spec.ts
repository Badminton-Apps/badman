import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Test, TestingModule } from "@nestjs/testing";
import { BadRequestException, NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  Assembly,
  EncounterCompetition,
  Player,
  Team,
  TeamPlayerMembership,
} from "@badman/backend-database";
import { AssemblyValidationService } from "@badman/backend-assembly";
import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import { RankingSystemService } from "@badman/backend-ranking";
import * as Sentry from "@sentry/nestjs";
import { AssemblyResolver, mergeLineUp } from "./assembly.resolver";
import { ErrorCode } from "../../../utils/error-codes";
import { Sequelize } from "sequelize-typescript";
import { alsoRunInTimezone } from "../../../../../../jest.also-run-in-timezone";
import { syncTeamPlayersFromLineUp } from "../../team/team-player-list";

jest.mock("@sentry/nestjs", () => ({ captureException: jest.fn() }));
jest.mock("../../team/team-player-list", () => ({
  syncTeamPlayersFromLineUp: jest.fn().mockResolvedValue(undefined),
}));

describe("AssemblyResolver", () => {
  let resolver: AssemblyResolver;
  let mockAssemblyService: { validate: jest.Mock; anyRuleBlocks: jest.Mock };
  let mockRankingSystemService: { getPrimary: jest.Mock; getById: jest.Mock };
  let mockEncounterGamesService: { generateGames: jest.Mock };

  const fakeSequelize = { transaction: jest.fn() };

  const buildUser = (id = "user-uuid", allowed = true) =>
    ({
      id,
      fullName: "Test User",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  beforeEach(async () => {
    mockAssemblyService = {
      validate: jest.fn(),
      anyRuleBlocks: jest.fn().mockResolvedValue(false),
    };
    mockRankingSystemService = { getPrimary: jest.fn(), getById: jest.fn() };
    mockEncounterGamesService = { generateGames: jest.fn().mockResolvedValue([]) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AssemblyResolver,
        { provide: AssemblyValidationService, useValue: mockAssemblyService },
        { provide: RankingSystemService, useValue: mockRankingSystemService },
        { provide: EncounterGamesGenerationService, useValue: mockEncounterGamesService },
        { provide: Sequelize, useValue: fakeSequelize },
      ],
    }).compile();

    resolver = module.get<AssemblyResolver>(AssemblyResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("validateAssembly (query)", () => {
    it("delegates validation to AssemblyValidationService", async () => {
      const fakeOutput = { valid: true, errors: [] };
      mockAssemblyService.validate.mockResolvedValue(fakeOutput);
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);
      jest.spyOn(Team, "findOne").mockResolvedValue(null);
      const result = await resolver.validateAssembly(buildUser(), {
        teamId: "t-uuid",
        encounterId: "enc-uuid",
      } as any);
      expect(mockAssemblyService.validate).toHaveBeenCalled();
      expect(result).toBe(fakeOutput);
    });

    // The checks that read other saved line-ups only run for a caller on the team's own side
    // under the line-up visibility rule (BAD-454, BAD-485).
    describe("reading other saved line-ups", () => {
      const HOME = "11111111-1111-4111-8111-111111111111";
      const AWAY = "22222222-2222-4222-8222-222222222222";
      const OTHER = "33333333-3333-4333-8333-333333333333";
      const SLUG = "home-team-slug";
      const input = { teamId: HOME, encounterId: "enc-1" } as any;
      const encounter = {
        id: "enc-1",
        // Started, so the opposing team may see this team's own line-up by now.
        date: new Date("2026-10-24T18:00:00Z"),
        homeTeamId: HOME,
        awayTeamId: AWAY,
        gameLeaderId: "game-leader",
      } as unknown as EncounterCompetition;

      const asUser = (id: string | undefined, permissions: string[] = []) =>
        ({
          id,
          hasAnyPermission: jest.fn(async (required: string[]) =>
            required.some((permission) => permissions.includes(permission))
          ),
        }) as unknown as Player;

      const readsOtherLineUps = async (user: Player, assembly = input) => {
        await resolver.validateAssembly(user, assembly);
        return mockAssemblyService.validate.mock.calls[0][2];
      };

      beforeEach(() => {
        mockAssemblyService.validate.mockResolvedValue({ valid: true });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(encounter);
        jest.spyOn(Team, "findAll").mockResolvedValue([
          { id: HOME, clubId: "home-club", captainId: "home-captain" },
          { id: AWAY, clubId: "away-club", captainId: "away-captain" },
        ] as unknown as Team[]);
        jest.spyOn(TeamPlayerMembership, "findAll").mockResolvedValue([]);
        jest.spyOn(Assembly, "findAll").mockResolvedValue([]);
      });

      it("skips them for an anonymous caller", async () => {
        await expect(readsOtherLineUps(asUser(undefined))).resolves.toEqual({
          readOtherLineUps: false,
          readOpponentLineUp: false,
        });
        expect(EncounterCompetition.findByPk).not.toHaveBeenCalled();
      });

      it("skips them for the opposing team's captain, also after the start", async () => {
        await expect(readsOtherLineUps(asUser("away-captain"))).resolves.toEqual({
          readOtherLineUps: false,
          readOpponentLineUp: false,
        });
      });

      it("reads them for the team's own captain", async () => {
        await expect(readsOtherLineUps(asUser("home-captain"))).resolves.toEqual({
          readOtherLineUps: true,
          readOpponentLineUp: true,
        });
      });

      it("reads them for a team admin of the team's club", async () => {
        await expect(
          readsOtherLineUps(asUser("club-admin", ["home-club_edit:team"]))
        ).resolves.toEqual({ readOtherLineUps: true, readOpponentLineUp: true });
      });

      it("reads them for Badminton Vlaanderen staff", async () => {
        await expect(readsOtherLineUps(asUser("staff", ["change-any:encounter"]))).resolves.toEqual(
          { readOtherLineUps: true, readOpponentLineUp: true }
        );
      });

      it("skips them for a team that does not play in the encounter", async () => {
        await expect(
          readsOtherLineUps(asUser("staff", ["change-any:encounter"]), {
            teamId: OTHER,
            encounterId: "enc-1",
          })
        ).resolves.toEqual({ readOtherLineUps: false, readOpponentLineUp: false });
      });

      it("skips them for an encounter that does not exist", async () => {
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);

        await expect(readsOtherLineUps(asUser("home-captain"))).resolves.toEqual({
          readOtherLineUps: false,
          readOpponentLineUp: false,
        });
      });

      it("finds the team by its slug", async () => {
        jest.spyOn(Team, "findOne").mockResolvedValue({ id: HOME } as unknown as Team);

        await expect(
          readsOtherLineUps(asUser("home-captain"), { teamId: SLUG, encounterId: "enc-1" })
        ).resolves.toEqual({ readOtherLineUps: true, readOpponentLineUp: true });
      });
      // The own side reads the club's other line-ups at once, but the opponent's only once the
      // caller may see it: from the planned start (BAD-485, BAD-470).
      it("reads the opponent's line-up for the own captain only from the start", async () => {
        jest
          .spyOn(EncounterCompetition, "findByPk")
          .mockResolvedValue({ ...encounter, date: new Date("2999-01-01T18:00:00Z") } as never);

        await expect(readsOtherLineUps(asUser("home-captain"))).resolves.toEqual({
          readOtherLineUps: true,
          readOpponentLineUp: false,
        });
      });
    });
  });

  describe("createAssembly (mutation)", () => {
    const input = { encounterId: "enc-uuid", teamId: "t-uuid" } as any;

    it.each([
      ["encounterId", { teamId: "t-uuid" }],
      ["teamId", { encounterId: "enc-uuid" }],
    ])("refuses a line-up without %s as BAD_USER_INPUT (BAD-477)", async (field, partial) => {
      await expect(resolver.createAssembly(buildUser(), partial as any)).rejects.toMatchObject({
        extensions: { code: "BAD_USER_INPUT", field },
      });
    });

    beforeEach(() => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue({
        id: "enc-uuid",
        homeTeamId: "t-uuid",
        awayTeamId: "other-team-uuid",
        tempHomeCaptainId: "temp-home-uuid",
        tempAwayCaptainId: "temp-away-uuid",
      } as unknown as EncounterCompetition);
      jest.spyOn(Team, "findByPk").mockResolvedValue({
        id: "t-uuid",
        clubId: "club-uuid",
        captainId: "captain-uuid",
      } as unknown as Team);
    });

    it("throws NotFoundException when the encounter does not exist", async () => {
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);
      await expect(resolver.createAssembly(buildUser(), input)).rejects.toThrow(NotFoundException);
    });

    it("throws NotFoundException when the team does not exist", async () => {
      jest.spyOn(Team, "findByPk").mockResolvedValue(null);
      await expect(resolver.createAssembly(buildUser(), input)).rejects.toThrow(NotFoundException);
    });

    it("rejects a team that does not play in the encounter, even for its captain", async () => {
      jest.spyOn(Team, "findByPk").mockResolvedValue({
        id: "unrelated-team-uuid",
        clubId: "club-uuid",
        captainId: "captain-uuid",
      } as unknown as Team);
      const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

      await expect(
        resolver.createAssembly(buildUser("captain-uuid", false), {
          encounterId: "enc-uuid",
          teamId: "unrelated-team-uuid",
        } as any)
      ).rejects.toThrow(BadRequestException);
      expect(findOrCreate).not.toHaveBeenCalled();
      expect(mockEncounterGamesService.generateGames).not.toHaveBeenCalled();
    });

    it("rejects a user who is not the captain and lacks permissions, without saving", async () => {
      const findOrCreate = jest.spyOn(Assembly, "findOrCreate");
      const user = buildUser("stranger-uuid", false);

      await expect(resolver.createAssembly(user, input)).rejects.toThrow(UnauthorizedException);

      expect(user.hasAnyPermission).toHaveBeenCalledWith([
        "change-any:encounter",
        "edit-any:club",
        "club-uuid_edit:team",
        "club-uuid_enter:results",
      ]);
      expect(findOrCreate).not.toHaveBeenCalled();
    });

    it("rejects the other side's temporary captain", async () => {
      const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

      await expect(
        resolver.createAssembly(buildUser("temp-away-uuid", false), input)
      ).rejects.toThrow(UnauthorizedException);
      expect(findOrCreate).not.toHaveBeenCalled();
    });

    it.each([
      ["the team captain", "captain-uuid"],
      ["the team's temporary captain", "temp-home-uuid"],
    ])("allows %s without any permission", async (_role, userId) => {
      const newAssembly = { id: "a-new" } as unknown as Assembly;
      jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([newAssembly, true]);
      const user = buildUser(userId, false);

      await expect(resolver.createAssembly(user, input)).resolves.toBe(newAssembly);
      expect(user.hasAnyPermission).not.toHaveBeenCalled();
    });

    describe("game leader", () => {
      const date = new Date("2026-10-24T18:00:00Z");
      const HOUR = 60 * 60 * 1000;
      const awayInput = { encounterId: "enc-uuid", teamId: "away-team-uuid" } as any;

      beforeEach(() => {
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue({
          id: "enc-uuid",
          date,
          gameLeaderId: "leader-uuid",
          homeTeamId: "t-uuid",
          awayTeamId: "away-team-uuid",
        } as unknown as EncounterCompetition);
        jest.spyOn(Team, "findByPk").mockImplementation((async (id: string) => ({
          id,
          clubId: `club-of-${id}`,
          captainId: `captain-of-${id}`,
        })) as never);
      });

      afterEach(() => jest.useRealTimers());

      it.each([
        ["home", input],
        ["away", awayInput],
      ])("saves the %s assembly inside the period", async (_side, assemblyInput) => {
        jest.useFakeTimers({ now: new Date(date.getTime() + HOUR) });
        const saved = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);

        await expect(
          resolver.createAssembly(buildUser("leader-uuid", false), assemblyInput)
        ).resolves.toBe(saved);
      });

      it.each([
        ["at the planned start", 0],
        ["at start + 36h", 36 * HOUR],
      ])("is allowed %s", async (_label, offset) => {
        jest.useFakeTimers({ now: new Date(date.getTime() + offset) });
        const saved = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);

        await expect(resolver.createAssembly(buildUser("leader-uuid", false), input)).resolves.toBe(
          saved
        );
      });

      it("refuses a finished encounter with ENCOUNTER_FINISHED and logs the refusal", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() + HOUR) });
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue({
          id: "enc-uuid",
          date,
          finished: true,
          gameLeaderId: "leader-uuid",
          homeTeamId: "t-uuid",
          awayTeamId: "away-team-uuid",
        } as unknown as EncounterCompetition);
        const warn = jest.spyOn(resolver["logger"], "warn").mockImplementation();
        const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

        await expect(
          resolver.createAssembly(buildUser("leader-uuid", false), awayInput)
        ).rejects.toMatchObject({
          extensions: { code: ErrorCode.ENCOUNTER_FINISHED, encounterId: "enc-uuid" },
        });
        expect(findOrCreate).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(ErrorCode.ENCOUNTER_FINISHED));
      });

      it("refuses before the start with ENCOUNTER_NOT_STARTED and logs the refusal", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() - 1000) });
        const warn = jest.spyOn(resolver["logger"], "warn").mockImplementation();
        const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

        await expect(
          resolver.createAssembly(buildUser("leader-uuid", false), awayInput)
        ).rejects.toMatchObject({
          extensions: {
            code: ErrorCode.ENCOUNTER_NOT_STARTED,
            encounterId: "enc-uuid",
            startsAt: "2026-10-24T18:00:00.000Z",
          },
        });
        expect(findOrCreate).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("enc-uuid"));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("away-team-uuid"));
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(ErrorCode.ENCOUNTER_NOT_STARTED));
      });

      it("refuses after 36 hours with RESULT_EDIT_WINDOW_CLOSED and logs the refusal", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() + 36 * HOUR + 1) });
        const warn = jest.spyOn(resolver["logger"], "warn").mockImplementation();
        const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

        await expect(
          resolver.createAssembly(buildUser("leader-uuid", false), input)
        ).rejects.toMatchObject({
          extensions: {
            code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED,
            encounterId: "enc-uuid",
            deadline: "2026-10-26T06:00:00.000Z",
          },
        });
        expect(findOrCreate).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(ErrorCode.RESULT_EDIT_WINDOW_CLOSED)
        );
      });

      it("gives UnauthorizedException to the game leader of another encounter", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() + HOUR) });
        const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

        await expect(
          resolver.createAssembly(buildUser("leader-of-other-encounter", false), input)
        ).rejects.toThrow(UnauthorizedException);
        expect(findOrCreate).not.toHaveBeenCalled();
      });

      it("gives UnauthorizedException to a game leader who was replaced", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() + HOUR) });

        await expect(
          resolver.createAssembly(buildUser("old-leader-uuid", false), input)
        ).rejects.toThrow(UnauthorizedException);
      });

      it("does not limit a game leader who is also the team captain", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() - 10 * HOUR) });
        jest.spyOn(Team, "findByPk").mockResolvedValue({
          id: "t-uuid",
          clubId: "club-uuid",
          captainId: "leader-uuid",
        } as unknown as Team);
        const saved = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);

        await expect(resolver.createAssembly(buildUser("leader-uuid", false), input)).resolves.toBe(
          saved
        );
      });

      it("does not limit a game leader holding a claim", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() + 100 * HOUR) });
        const saved = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);

        await expect(resolver.createAssembly(buildUser("leader-uuid", true), input)).resolves.toBe(
          saved
        );
      });
    });

    describe("after the start only the game leader changes the line-up (BAD-494)", () => {
      // 20:00 in Brussels, written with its offset so the test does not depend on the server timezone.
      const date = new Date("2026-11-14T20:00:00+01:00");
      const at = (time: string) => new Date(`2026-11-14T${time}:00+01:00`);
      const saved = { id: "a-new" } as unknown as Assembly;

      const userWith = (id: string, claims: string[] = []) =>
        ({
          id,
          fullName: "Test User",
          hasAnyPermission: jest.fn(async (permissions: string[]) =>
            permissions.some((permission) => claims.includes(permission))
          ),
        }) as unknown as Player;

      const encounterAt = (encounterDate: Date | undefined) =>
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue({
          id: "enc-uuid",
          date: encounterDate,
          gameLeaderId: "leader-uuid",
          homeTeamId: "t-uuid",
          awayTeamId: "other-team-uuid",
          tempHomeCaptainId: "temp-home-uuid",
        } as unknown as EncounterCompetition);

      beforeEach(() => {
        encounterAt(date);
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);
      });

      afterEach(() => jest.useRealTimers());

      it.each([
        ["the team captain", userWith("captain-uuid")],
        ["the temporary captain", userWith("temp-home-uuid")],
        ["a club team admin", userWith("club-admin-uuid", ["club-uuid_edit:team"])],
        ["a club result enterer", userWith("club-results-uuid", ["club-uuid_enter:results"])],
      ])("refuses %s at 20:30 for a 20:00 start with ENCOUNTER_STARTED", async (_role, user) => {
        jest.useFakeTimers({ now: at("20:30") });
        const warn = jest.spyOn(resolver["logger"], "warn").mockImplementation();

        await expect(resolver.createAssembly(user, input)).rejects.toMatchObject({
          extensions: {
            code: ErrorCode.ENCOUNTER_STARTED,
            encounterId: "enc-uuid",
            startsAt: date.toISOString(),
          },
        });
        expect(Assembly.findOrCreate).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(ErrorCode.ENCOUNTER_STARTED));
      });

      it("refuses the captain at the planned start itself", async () => {
        jest.useFakeTimers({ now: date });

        await expect(
          resolver.createAssembly(userWith("captain-uuid"), input)
        ).rejects.toMatchObject({ extensions: { code: ErrorCode.ENCOUNTER_STARTED } });
      });

      it.each([
        ["the team captain", userWith("captain-uuid")],
        ["a club team admin", userWith("club-admin-uuid", ["club-uuid_edit:team"])],
      ])("allows %s at 19:59", async (_role, user) => {
        jest.useFakeTimers({ now: at("19:59") });

        await expect(resolver.createAssembly(user, input)).resolves.toBe(saved);
      });

      it.each([
        ["the game leader", userWith("leader-uuid")],
        ["an encounter admin", userWith("admin-uuid", ["change-any:encounter"])],
        ["a Badminton Vlaanderen club admin", userWith("bv-uuid", ["edit-any:club"])],
      ])("allows %s at 20:30", async (_role, user) => {
        jest.useFakeTimers({ now: at("20:30") });

        await expect(resolver.createAssembly(user, input)).resolves.toBe(saved);
      });

      it("keeps the encounter admin's right after the game leader's period", async () => {
        jest.useFakeTimers({ now: new Date(date.getTime() + 40 * 60 * 60 * 1000) });

        await expect(
          resolver.createAssembly(userWith("admin-uuid", ["change-any:encounter"]), input)
        ).resolves.toBe(saved);
      });

      it("lets a captain who is the game leader save within the game leader's period", async () => {
        jest.useFakeTimers({ now: at("20:30") });
        jest.spyOn(Team, "findByPk").mockResolvedValue({
          id: "t-uuid",
          clubId: "club-uuid",
          captainId: "leader-uuid",
        } as unknown as Team);

        await expect(resolver.createAssembly(userWith("leader-uuid"), input)).resolves.toBe(saved);
      });

      it("allows the captain for an encounter without a date", async () => {
        encounterAt(undefined);
        jest.useFakeTimers({ now: at("20:30") });

        await expect(resolver.createAssembly(userWith("captain-uuid"), input)).resolves.toBe(saved);
      });

      it("keeps refusing a stranger with UnauthorizedException after the start", async () => {
        jest.useFakeTimers({ now: at("20:30") });

        await expect(resolver.createAssembly(userWith("stranger-uuid"), input)).rejects.toThrow(
          UnauthorizedException
        );
      });

      describe("keeps the line-up from the start", () => {
        const startLineup = {
          single1: "p1",
          single2: "p2",
          double1: ["p1", "p3"],
          subtitudes: ["p4"],
        };

        const savedLineup = (fields: Partial<Assembly> = {}) => {
          const row = {
            id: "a-existing",
            encounterId: "enc-uuid",
            teamId: "t-uuid",
            captainId: "captain-uuid",
            assembly: startLineup,
            ...fields,
          } as unknown as Assembly & { update: jest.Mock };
          row.update = jest.fn().mockResolvedValue(row);
          jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([row, false]);
          return row;
        };

        it("keeps the original when the game leader changes the line-up after the start", async () => {
          jest.useFakeTimers({ now: at("20:30") });
          const row = savedLineup({ rankingDate: "2026-11-14" });

          await resolver.createAssembly(userWith("leader-uuid"), {
            ...input,
            single1: "p9",
            captainId: "p9",
          });

          expect(row.update).toHaveBeenCalledWith(
            expect.objectContaining({
              assembly: expect.objectContaining({ single1: "p9", single2: "p2" }),
              captainId: "p9",
              startAssembly: startLineup,
              startCaptainId: "captain-uuid",
              changedAfterStartAt: at("20:30"),
              rankingDate: "2026-11-14",
            })
          );
        });

        it("keeps the original also when an encounter admin changes it after the start", async () => {
          jest.useFakeTimers({ now: at("21:00") });
          const row = savedLineup();

          await resolver.createAssembly(userWith("admin-uuid", ["change-any:encounter"]), {
            ...input,
            single1: "p9",
          });

          expect(row.update).toHaveBeenCalledWith(
            expect.objectContaining({
              startAssembly: startLineup,
              changedAfterStartAt: at("21:00"),
            })
          );
        });

        it("keeps the ranking date checked before the start when the encounter moved since", async () => {
          // Saved before the start for 14 November; the sync later moved the encounter to 28 November.
          encounterAt(new Date("2026-11-28T20:00:00+01:00"));
          jest.useFakeTimers({ now: new Date("2026-11-28T20:30:00+01:00") });
          const row = savedLineup({ rankingDate: "2026-11-14" });

          await resolver.createAssembly(userWith("leader-uuid"), { ...input, single1: "p9" });

          expect(row.update).toHaveBeenCalledWith(
            expect.objectContaining({ startAssembly: startLineup, rankingDate: "2026-11-14" })
          );
        });

        it("falls back to the playing date for a line-up saved before the ranking date existed", async () => {
          jest.useFakeTimers({ now: at("20:30") });
          const row = savedLineup({ rankingDate: null });

          await resolver.createAssembly(userWith("leader-uuid"), { ...input, single1: "p9" });

          expect(row.update.mock.calls[0][0].rankingDate).toBe("2026-11-14");
        });

        it("does not overwrite the kept line-up on a second change", async () => {
          jest.useFakeTimers({ now: at("21:00") });
          const row = savedLineup({
            assembly: { ...startLineup, single1: "p9" },
            startAssembly: startLineup,
            startCaptainId: "captain-uuid",
            changedAfterStartAt: at("20:30"),
            rankingDate: "2026-11-14",
          });

          await resolver.createAssembly(userWith("leader-uuid"), { ...input, single2: "p8" });

          const update = row.update.mock.calls[0][0];
          expect(update.assembly).toEqual(
            expect.objectContaining({ single1: "p9", single2: "p8" })
          );
          expect(update).not.toHaveProperty("startAssembly");
          expect(update).not.toHaveProperty("startCaptainId");
          expect(update).not.toHaveProperty("changedAfterStartAt");
          expect(update).not.toHaveProperty("rankingDate");
        });

        it("stores the playing date as the ranking date on a save before the start", async () => {
          jest.useFakeTimers({ now: at("19:59") });
          const row = savedLineup();

          await resolver.createAssembly(userWith("captain-uuid"), { ...input, single1: "p9" });

          const update = row.update.mock.calls[0][0];
          expect(update.rankingDate).toBe("2026-11-14");
          expect(update).not.toHaveProperty("startAssembly");
          expect(update).not.toHaveProperty("changedAfterStartAt");
        });

        it("follows a moved encounter's new date before the start", async () => {
          encounterAt(new Date("2026-11-21T20:00:00+01:00"));
          jest.useFakeTimers({ now: at("20:30") });
          const row = savedLineup({ rankingDate: "2026-11-14" });

          await resolver.createAssembly(userWith("captain-uuid"), { ...input, single1: "p9" });

          expect(row.update.mock.calls[0][0].rankingDate).toBe("2026-11-21");
        });

        it("stores the ranking date on a new line-up before the start", async () => {
          jest.useFakeTimers({ now: at("19:00") });
          const findOrCreate = jest
            .spyOn(Assembly, "findOrCreate")
            .mockResolvedValue([saved, true]);

          await resolver.createAssembly(userWith("captain-uuid"), { ...input, single1: "p1" });

          const defaults = findOrCreate.mock.calls[0][0].defaults as Assembly;
          expect(defaults.rankingDate).toBe("2026-11-14");
          expect(defaults.changedAfterStartAt).toBeUndefined();
        });

        it("marks a line-up first saved after the start as having no start-time line-up", async () => {
          jest.useFakeTimers({ now: at("20:30") });
          const findOrCreate = jest
            .spyOn(Assembly, "findOrCreate")
            .mockResolvedValue([saved, true]);

          await resolver.createAssembly(userWith("leader-uuid"), { ...input, single1: "p1" });

          const defaults = findOrCreate.mock.calls[0][0].defaults as Assembly;
          expect(defaults.startAssembly).toBeUndefined();
          expect(defaults.changedAfterStartAt).toEqual(at("20:30"));
          expect(defaults.rankingDate).toBe("2026-11-14");
        });

        it("stores no ranking date for an encounter without a date", async () => {
          encounterAt(undefined);
          jest.useFakeTimers({ now: at("20:30") });
          const row = savedLineup();

          await resolver.createAssembly(userWith("captain-uuid"), { ...input, single1: "p9" });

          const update = row.update.mock.calls[0][0];
          expect(update.rankingDate).toBeNull();
          expect(update).not.toHaveProperty("startAssembly");
        });
      });
    });

    describe("blocking line-up rules (BAD-452)", () => {
      // 20:00 in Brussels, written with its offset so the test does not depend on the server timezone.
      const date = new Date("2026-11-14T20:00:00+01:00");
      const at = (time: string) => new Date(`2026-11-14T${time}:00+01:00`);
      const captain = () =>
        ({
          id: "captain-uuid",
          fullName: "Captain",
          hasAnyPermission: jest.fn().mockResolvedValue(false),
        }) as unknown as Player;
      const gameLeader = () =>
        ({
          id: "leader-uuid",
          fullName: "Game Leader",
          hasAnyPermission: jest.fn().mockResolvedValue(false),
        }) as unknown as Player;

      const blockingError = {
        message: "all.competition.team-assembly.errors.comp-status-html",
        params: { player: { id: "p1", fullName: "Jan" } },
        blocking: true,
      };
      const reportedError = {
        message: "all.competition.team-assembly.errors.player-order-highest",
        params: { game: "single1" },
      };

      beforeEach(() => {
        jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue({
          id: "enc-uuid",
          date,
          gameLeaderId: "leader-uuid",
          homeTeamId: "t-uuid",
          awayTeamId: "other-team-uuid",
        } as unknown as EncounterCompetition);
        // The line-up visibility lookup (BAD-454).
        jest.spyOn(Team, "findAll").mockResolvedValue([
          { id: "t-uuid", clubId: "club-uuid", captainId: "captain-uuid" },
          { id: "other-team-uuid", clubId: "other-club-uuid", captainId: "other-captain-uuid" },
        ] as unknown as Team[]);
        jest.spyOn(TeamPlayerMembership, "findAll").mockResolvedValue([]);
        jest.spyOn(Assembly, "findAll").mockResolvedValue([]);
      });

      afterEach(() => jest.useRealTimers());

      it("refuses a line-up a blocking rule fails before the start, without saving", async () => {
        jest.useFakeTimers({ now: at("19:30") });
        mockAssemblyService.anyRuleBlocks.mockResolvedValue(true);
        mockAssemblyService.validate.mockResolvedValue({
          valid: false,
          blocked: true,
          errors: [blockingError, reportedError],
          warnings: [{ message: "all.competition.team-assembly.warnings.player-club" }],
        });
        jest.spyOn(Assembly, "findOne").mockResolvedValue(null);
        const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

        await expect(
          resolver.createAssembly(captain(), { ...input, single1: "p1" })
        ).rejects.toMatchObject({
          extensions: {
            code: ErrorCode.VALIDATION_FAILED,
            issue: "line-up-rules",
            errors: [{ message: blockingError.message, params: blockingError.params }],
          },
        });
        expect(findOrCreate).not.toHaveBeenCalled();
        expect(mockEncounterGamesService.generateGames).not.toHaveBeenCalled();
      });

      it("decides from the errors, also when the result carries no blocked flag", async () => {
        jest.useFakeTimers({ now: at("19:30") });
        mockAssemblyService.anyRuleBlocks.mockResolvedValue(true);
        mockAssemblyService.validate.mockResolvedValue({ valid: false, errors: [blockingError] });
        jest.spyOn(Assembly, "findOne").mockResolvedValue(null);
        const findOrCreate = jest.spyOn(Assembly, "findOrCreate");

        await expect(resolver.createAssembly(captain(), input)).rejects.toMatchObject({
          extensions: { code: ErrorCode.VALIDATION_FAILED, issue: "line-up-rules" },
        });
        expect(findOrCreate).not.toHaveBeenCalled();
      });

      it("saves when the check itself fails, and reports it", async () => {
        jest.useFakeTimers({ now: at("19:30") });
        mockAssemblyService.anyRuleBlocks.mockResolvedValue(true);
        const failure = new Error("No sub event found");
        mockAssemblyService.validate.mockRejectedValue(failure);
        jest.spyOn(Assembly, "findOne").mockResolvedValue(null);
        const logged = jest.spyOn(resolver["logger"], "error").mockImplementation();
        const saved = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);

        await expect(resolver.createAssembly(captain(), input)).resolves.toBe(saved);
        expect(Sentry.captureException).toHaveBeenCalledWith(failure);
        expect(logged).toHaveBeenCalledWith(expect.stringContaining("saving anyway"), failure);
      });

      it("checks the line-up as it will be saved, with the club of the team", async () => {
        jest.useFakeTimers({ now: at("19:30") });
        mockAssemblyService.anyRuleBlocks.mockResolvedValue(true);
        mockAssemblyService.validate.mockResolvedValue({ valid: true, blocked: false, errors: [] });
        jest.spyOn(Assembly, "findOne").mockResolvedValue({
          assembly: { single1: "p1", single2: "p2", double1: ["p1", "p3"], subtitudes: ["p4"] },
        } as unknown as Assembly);
        jest
          .spyOn(Assembly, "findOrCreate")
          .mockResolvedValue([{ id: "a-new" } as unknown as Assembly, true]);

        await resolver.createAssembly(captain(), { ...input, single2: "p5", subtitudes: [] });

        expect(mockAssemblyService.anyRuleBlocks).toHaveBeenCalledWith({
          playerId: "captain-uuid",
          teamId: "t-uuid",
          clubId: "club-uuid",
        });
        expect(mockAssemblyService.validate).toHaveBeenCalledWith(
          expect.objectContaining({
            encounterId: "enc-uuid",
            teamId: "t-uuid",
            single1: "p1",
            single2: "p5",
            double1: ["p1", "p3"],
            subtitudes: [],
          }),
          { playerId: "captain-uuid", teamId: "t-uuid", clubId: "club-uuid" },
          // The captain is on the team's own side, so other saved line-ups are read (BAD-454).
          { readOtherLineUps: true }
        );
        expect(Assembly.findOrCreate).toHaveBeenCalled();
      });

      it("saves when the failing rules only report their errors", async () => {
        jest.useFakeTimers({ now: at("19:30") });
        mockAssemblyService.anyRuleBlocks.mockResolvedValue(true);
        mockAssemblyService.validate.mockResolvedValue({
          valid: false,
          blocked: false,
          errors: [reportedError],
        });
        jest.spyOn(Assembly, "findOne").mockResolvedValue(null);
        const saved = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);

        await expect(resolver.createAssembly(captain(), input)).resolves.toBe(saved);
      });

      it("does not validate when no rule blocks", async () => {
        jest.useFakeTimers({ now: at("19:30") });
        jest
          .spyOn(Assembly, "findOrCreate")
          .mockResolvedValue([{ id: "a-new" } as unknown as Assembly, true]);

        await resolver.createAssembly(captain(), input);

        expect(mockAssemblyService.validate).not.toHaveBeenCalled();
      });

      it("never blocks the game leader's changes after the start", async () => {
        jest.useFakeTimers({ now: at("20:30") });
        mockAssemblyService.anyRuleBlocks.mockResolvedValue(true);
        mockAssemblyService.validate.mockResolvedValue({
          valid: false,
          blocked: true,
          errors: [blockingError],
        });
        const saved = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([saved, true]);

        await expect(resolver.createAssembly(gameLeader(), input)).resolves.toBe(saved);
        expect(mockAssemblyService.validate).not.toHaveBeenCalled();
      });
    });

    it("throws Error when assembly input is null", async () => {
      await expect(resolver.createAssembly(buildUser(), null as any)).rejects.toThrow(
        "Assembly is required"
      );
    });

    it("throws Error when encounterId is missing", async () => {
      await expect(
        resolver.createAssembly(buildUser(), { teamId: "t-uuid" } as any)
      ).rejects.toThrow("Encounter is required");
    });

    it("throws Error when teamId is missing", async () => {
      await expect(
        resolver.createAssembly(buildUser(), { encounterId: "enc-uuid" } as any)
      ).rejects.toThrow("Team is required");
    });

    it("refuses a caller without a player as UNAUTHENTICATED (BAD-477)", async () => {
      await expect(
        resolver.createAssembly(
          { fullName: "No Id" } as unknown as Player,
          { encounterId: "enc-uuid", teamId: "t-uuid" } as any
        )
      ).rejects.toMatchObject({ extensions: { code: "UNAUTHENTICATED" } });
    });

    it("creates and returns new assembly when not found", async () => {
      const newAssembly = {
        id: "a-new",
        encounterId: "enc-uuid",
        teamId: "t-uuid",
      } as unknown as Assembly;
      jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([newAssembly, true]);
      const result = await resolver.createAssembly(buildUser(), {
        encounterId: "enc-uuid",
        teamId: "t-uuid",
      } as any);
      expect(result).toBe(newAssembly);
    });

    it("updates and returns existing assembly when already exists", async () => {
      const existingAssembly = {
        id: "a-existing",
        encounterId: "enc-uuid",
        teamId: "t-uuid",
        assembly: {},
        update: jest.fn().mockResolvedValue({ id: "a-existing" }),
      } as unknown as Assembly;
      jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([existingAssembly, false]);
      const result = await resolver.createAssembly(buildUser(), {
        encounterId: "enc-uuid",
        teamId: "t-uuid",
      } as any);
      expect(existingAssembly.update).toHaveBeenCalled();
    });

    describe("game generation after saving (BAD-416, D2)", () => {
      it("regenerates the encounter's games after creating an assembly", async () => {
        const newAssembly = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([newAssembly, true]);

        await resolver.createAssembly(buildUser(), input);

        expect(mockEncounterGamesService.generateGames).toHaveBeenCalledTimes(1);
        expect(mockEncounterGamesService.generateGames).toHaveBeenCalledWith("enc-uuid");
      });

      it("regenerates the encounter's games after updating an assembly", async () => {
        const existing = {
          id: "a-existing",
          assembly: {},
          update: jest.fn().mockResolvedValue({ id: "a-existing" }),
        } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([existing, false]);

        await resolver.createAssembly(buildUser(), { ...input, single1: "p9" });

        expect(existing.update).toHaveBeenCalled();
        expect(mockEncounterGamesService.generateGames).toHaveBeenCalledWith("enc-uuid");
      });

      it("still returns the saved assembly when generating the games fails", async () => {
        const newAssembly = { id: "a-new" } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([newAssembly, true]);
        mockEncounterGamesService.generateGames.mockRejectedValue(new Error("generation failed"));

        await expect(resolver.createAssembly(buildUser(), input)).resolves.toBe(newAssembly);
      });
    });

    describe("team player list after saving (BAD-497)", () => {
      const sync = syncTeamPlayersFromLineUp as jest.Mock;

      beforeEach(() => sync.mockReset().mockResolvedValue(undefined));

      it("puts the players of a first line-up on the list", async () => {
        const newAssembly = {
          id: "a-new",
          assembly: { single1: "p1" },
        } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([newAssembly, true]);

        await resolver.createAssembly(buildUser(), { ...input, single1: "p1" });

        expect(sync).toHaveBeenCalledWith(fakeSequelize, {
          teamId: "t-uuid",
          encounterId: "enc-uuid",
          before: undefined,
          after: { single1: "p1" },
          started: false,
          actorId: "user-uuid",
        });
      });

      it("passes the stored line-up and the new one when the line-up changes", async () => {
        // Like a real update, the row holds the new line-up afterwards (F5).
        const existing = {
          id: "a-existing",
          assembly: { single1: "p1", single2: "p2" },
        } as unknown as Assembly & { update: jest.Mock };
        existing.update = jest.fn(async (data: Partial<Assembly>) => {
          existing.assembly = data.assembly;
          return existing;
        });
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([existing, false]);

        await resolver.createAssembly(buildUser(), { ...input, single1: "p9" });

        expect(sync).toHaveBeenCalledWith(
          fakeSequelize,
          expect.objectContaining({
            before: { single1: "p1", single2: "p2" },
            after: expect.objectContaining({ single1: "p9", single2: "p2" }),
            started: false,
          })
        );
      });

      it("still returns the saved line-up when updating the list fails", async () => {
        const newAssembly = { id: "a-new", assembly: {} } as unknown as Assembly;
        jest.spyOn(Assembly, "findOrCreate").mockResolvedValue([newAssembly, true]);
        sync.mockRejectedValue(new Error("list failed"));

        await expect(resolver.createAssembly(buildUser(), input)).resolves.toBe(newAssembly);
        expect(Sentry.captureException).toHaveBeenCalled();
        expect(mockEncounterGamesService.generateGames).toHaveBeenCalledWith("enc-uuid");
      });

      it("does not touch the list when the save fails", async () => {
        jest.spyOn(Assembly, "findOrCreate").mockRejectedValue(new Error("db error"));

        await resolver.createAssembly(buildUser(), input);

        expect(sync).not.toHaveBeenCalled();
      });
    });

    it("returns null on unexpected error (graceful degradation)", async () => {
      jest.spyOn(Assembly, "findOrCreate").mockRejectedValue(new Error("db error"));
      const result = await resolver.createAssembly(buildUser(), {
        encounterId: "enc-uuid",
        teamId: "t-uuid",
      } as any);
      expect(result).toBeNull();
    });
  });

  describe("titularsPlayers (ResolveField)", () => {
    it("returns empty array when titularsPlayerData is null", async () => {
      const result = await resolver.titularsPlayers({ titularsPlayerData: null } as any);
      expect(result).toEqual([]);
    });

    it("throws NotFoundException when ranking system not found", async () => {
      mockRankingSystemService.getById.mockResolvedValue(null);
      await expect(
        resolver.titularsPlayers({
          titularsPlayerData: [{ id: "p1" }],
          systemId: "sys-uuid",
        } as any)
      ).rejects.toThrow(NotFoundException);
    });

    it("shows the May levels the titular index uses, not the current ones (BAD-407)", async () => {
      mockRankingSystemService.getById.mockResolvedValue({ amountOfLevels: 12, maxDiffLevels: 2 });
      const findAll = jest.spyOn(Player, "findAll");

      const result = await resolver.titularsPlayers({
        systemId: "sys-uuid",
        titularsPlayerData: [
          {
            id: "p1",
            fullName: "A",
            rankingPlaces: [{ single: 4, double: null, mix: 9 }],
            rankingLastPlaces: [{ single: 2, double: 2, mix: 2 }],
          },
          { id: "p2", fullName: "B", rankingPlaces: [] },
          undefined,
        ],
      } as any);

      expect(findAll).not.toHaveBeenCalled();
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: "p1", single: 4, double: 6, mix: 6 }),
          expect.objectContaining({ id: "p2", single: 12, double: 12, mix: 12 }),
        ])
      );
      expect(result).toHaveLength(2);
    });
  });

  describe("baseTeamPlayers (ResolveField)", () => {
    it("shows the enrollment levels stored on the entry (BAD-401)", async () => {
      jest
        .spyOn(Player, "findAll")
        .mockResolvedValue([{ id: "p1", toJSON: () => ({ id: "p1", fullName: "A" }) }] as any);

      mockRankingSystemService.getById.mockResolvedValue({ amountOfLevels: 12, maxDiffLevels: 2 });

      const result = await resolver.baseTeamPlayers({
        systemId: "sys-uuid",
        basePlayersData: [{ id: "P1", single: 5, double: 7, mix: null }],
      } as any);

      // An empty discipline of an older entry gets best + 2.
      expect(result).toEqual([
        expect.objectContaining({ id: "p1", fullName: "A", single: 5, double: 7, mix: 7 }),
      ]);
    });
  });
});

describe("mergeLineUp", () => {
  const stored = {
    single1: "p1",
    single2: "p2",
    double1: ["p1", "p3"],
    double2: ["p2", "p4"],
    subtitudes: ["p5"],
  };

  it("keeps the stored fields the input leaves out", () => {
    expect(mergeLineUp(stored, { encounterId: "e", teamId: "t", single2: "p6" })).toEqual({
      single1: "p1",
      single2: "p6",
      single3: undefined,
      single4: undefined,
      double1: ["p1", "p3"],
      double2: ["p2", "p4"],
      double3: [],
      double4: [],
      subtitudes: ["p5"],
    });
  });

  it("replaces a field the input clears, and drops empty places in the doubles", () => {
    const merged = mergeLineUp(stored, {
      encounterId: "e",
      teamId: "t",
      single1: null as unknown as string,
      double1: ["p7", null as unknown as string],
      subtitudes: [],
    });

    expect(merged.single1).toBeNull();
    expect(merged.double1).toEqual(["p7"]);
    expect(merged.subtitudes).toEqual([]);
  });

  it("builds a full line-up from the input alone for a new line-up", () => {
    expect(mergeLineUp(undefined, { encounterId: "e", teamId: "t", single1: "p1" })).toEqual({
      single1: "p1",
      single2: undefined,
      single3: undefined,
      single4: undefined,
      double1: [],
      double2: [],
      double3: [],
      double4: [],
      subtitudes: [],
    });
  });
});

alsoRunInTimezone(__filename, "UTC");

describe("AssemblyResolver.createAssembly authorization (declared policy)", () => {
  it("needs a login; the permission is checked inside", async () => {
    await expect(authorizationOutcome(AssemblyResolver, "createAssembly", {})).resolves.toBe(
      "UNAUTHENTICATED"
    );
    await expect(
      authorizationOutcome(AssemblyResolver, "createAssembly", { user: testPlayer([]) })
    ).resolves.toBe("allowed");
  });
});
