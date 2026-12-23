import { Test, TestingModule } from "@nestjs/testing";
import { authorizationOutcome, testPlayer, expectRequiresAny } from "@badman/backend-authorization";
import { Logger } from "@nestjs/common";
import { GraphQLError } from "graphql";
import { Sequelize } from "sequelize-typescript";
import { FindOptions, Op } from "sequelize";
import {
  AuditService,
  Club,
  ClubPlayerMembership,
  ClubPlayerMembershipNewInput,
  ClubPlayerMembershipUpdateInput,
  ClubUpdateInput,
  Player,
  Team,
} from "@badman/backend-database";
import { ErrorCode } from "../../utils";
import { ClubsResolver } from "./club.resolver";
import { ClubMembershipFilterInput } from "./club-membership-filter.input";
import { ClubMembershipService } from "./club-membership.service";

describe("ClubsResolver", () => {
  let resolver: ClubsResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const MEMBERSHIP_ID = "9c1f2e3d-4b5a-4c6d-8e7f-0a1b2c3d4e5f";

  const userWithPermission = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  const fakeMembership = (overrides: Partial<ClubPlayerMembership> = {}) =>
    ({
      id: MEMBERSHIP_ID,
      clubId: "club-uuid",
      playerId: "player-uuid",
      start: new Date("2025-09-01"),
      end: null,
      membershipType: "NORMAL",
      confirmed: false,
      update: jest.fn().mockResolvedValue(undefined),
      destroy: jest.fn().mockResolvedValue(undefined),
      ...overrides,
    }) as unknown as ClubPlayerMembership;

  const CLUB_UUID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
  const PLAYER_UUID = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";

  const fakeClub = (id = CLUB_UUID) => ({ id }) as unknown as Club;

  const fakePlayer = (id = PLAYER_UUID) => ({ id }) as unknown as Player;

  const baseAddInput = (
    overrides: Partial<ClubPlayerMembershipNewInput> = {}
  ): ClubPlayerMembershipNewInput =>
    ({
      clubId: CLUB_UUID,
      playerId: PLAYER_UUID,
      start: new Date("2025-09-01"),
      end: undefined,
      membershipType: "NORMAL" as never,
      ...overrides,
    }) as ClubPlayerMembershipNewInput;

  const baseUpdateInput = (
    overrides: Partial<ClubPlayerMembershipUpdateInput> = {}
  ): ClubPlayerMembershipUpdateInput =>
    ({
      id: MEMBERSHIP_ID,
      membershipType: "LOAN" as never,
      ...overrides,
    }) as ClubPlayerMembershipUpdateInput;

  beforeEach(async () => {
    jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
    mockTransaction = {
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClubsResolver,
        ClubMembershipService,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
      ],
    }).compile();
    resolver = module.get<ClubsResolver>(ClubsResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  // ---------------------------------------------------------------------------
  // players() — nested where filter (005)
  // ---------------------------------------------------------------------------

  describe("players()", () => {
    const makeListArgs = (whereOverride?: Record<string, unknown>) => ({
      skip: undefined,
      take: undefined,
      where: whereOverride,
      order: undefined,
    });

    function setupFakeClub(resolvedPlayers: unknown[] = []) {
      let capturedOptions: FindOptions;
      const club = { getPlayers: jest.fn() } as unknown as Club;
      jest.spyOn(Club, "findByPk").mockResolvedValue(club);
      (club.getPlayers as jest.Mock).mockImplementation((opts: FindOptions) => {
        capturedOptions = opts;
        return Promise.resolve(resolvedPlayers);
      });
      return {
        fakeClub: club,
        getOptions: () => capturedOptions,
      };
    }

    it("omitted clubMembership preserves legacy confirmed=true filter", async () => {
      const { fakeClub, getOptions } = setupFakeClub([]);

      await resolver.players(fakeClub, makeListArgs() as never, true, undefined);

      const opts = getOptions();
      const confirmedKey = `$${ClubPlayerMembership.name}.confirmed$`;
      expect((opts.where as Record<string, unknown>)[confirmedKey]).toBe(true);
    });

    it("clubMembership: {} opts in (LEFT JOIN, no implicit confirmed)", async () => {
      const { fakeClub, getOptions } = setupFakeClub([]);
      const filter: ClubMembershipFilterInput = {};

      await resolver.players(fakeClub, makeListArgs() as never, true, filter);

      const opts = getOptions();
      const confirmedKey = `$${ClubPlayerMembership.name}.confirmed$`;
      const whereObj = (opts.where as Record<string, unknown>) ?? {};
      expect(whereObj[confirmedKey]).toBeUndefined();
      const includes = opts.include as unknown[];
      expect(includes).toBeDefined();
      const membershipInclude = (includes as Array<Record<string, unknown>>).find(
        (i) => i["as"] === "ClubPlayerMembership"
      );
      expect(membershipInclude).toBeDefined();
      expect(membershipInclude!["required"]).toBe(false);
    });

    it("LOAN + season window returns matching memberships including unconfirmed", async () => {
      const { fakeClub, getOptions } = setupFakeClub([]);
      const startBefore = new Date("2026-04-30");
      const endAfter = new Date("2025-09-01");
      const filter: ClubMembershipFilterInput = {
        membershipType: ["LOAN"],
        startBefore,
        endAfter,
      };

      await resolver.players(fakeClub, makeListArgs() as never, true, filter);

      const opts = getOptions();
      const includes = opts.include as Array<Record<string, unknown>>;
      const membershipInclude = includes.find((i) => i["as"] === "ClubPlayerMembership");
      expect(membershipInclude).toBeDefined();
      expect(membershipInclude!["required"]).toBe(true);
      const where = membershipInclude!["where"] as Record<string, unknown>;
      expect(where["membershipType"]).toEqual({ [Op.in]: ["LOAN"] });
      expect(where["start"]).toEqual({ [Op.lte]: startBefore });
      expect(where["end"]).toEqual({ [Op.gte]: endAfter });
      const confirmedKey = `$${ClubPlayerMembership.name}.confirmed$`;
      const whereObj = (opts.where as Record<string, unknown>) ?? {};
      expect(whereObj[confirmedKey]).toBeUndefined();
    });

    it("empty result is not an error", async () => {
      const { fakeClub } = setupFakeClub([]);
      const filter: ClubMembershipFilterInput = {
        membershipType: ["LOAN"],
        startBefore: new Date("2026-04-30"),
        endAfter: new Date("2025-09-01"),
      };

      const result = await resolver.players(fakeClub, makeListArgs() as never, true, filter);

      expect(result).toEqual([]);
    });

    it("NORMAL + confirmed:false + season window returns transfers", async () => {
      const { fakeClub, getOptions } = setupFakeClub([]);
      const startBefore = new Date("2026-04-30");
      const endAfter = new Date("2025-09-01");
      const filter: ClubMembershipFilterInput = {
        membershipType: ["NORMAL"],
        confirmed: false,
        startBefore,
        endAfter,
      };

      await resolver.players(fakeClub, makeListArgs() as never, true, filter);

      const opts = getOptions();
      const includes = opts.include as Array<Record<string, unknown>>;
      const membershipInclude = includes.find((i) => i["as"] === "ClubPlayerMembership");
      expect(membershipInclude).toBeDefined();
      const where = membershipInclude!["where"] as Record<string, unknown>;
      expect(where["membershipType"]).toEqual({ [Op.in]: ["NORMAL"] });
      expect(where["confirmed"]).toBe(false);
      expect(where["start"]).toEqual({ [Op.lte]: startBefore });
      expect(where["end"]).toEqual({ [Op.gte]: endAfter });
      const confirmedKey = `$${ClubPlayerMembership.name}.confirmed$`;
      const whereObj = (opts.where as Record<string, unknown>) ?? {};
      expect(whereObj[confirmedKey]).toBeUndefined();
    });

    it("explicit confirmed: false does not inject legacy filter", async () => {
      const { fakeClub, getOptions } = setupFakeClub([]);
      const filter: ClubMembershipFilterInput = { confirmed: false };

      await resolver.players(fakeClub, makeListArgs() as never, true, filter);

      const opts = getOptions();
      const includes = opts.include as Array<Record<string, unknown>>;
      const membershipInclude = includes.find((i) => i["as"] === "ClubPlayerMembership");
      expect(membershipInclude).toBeDefined();
      const where = membershipInclude!["where"] as Record<string, unknown>;
      expect(where["confirmed"]).toBe(false);
      const confirmedKey = `$${ClubPlayerMembership.name}.confirmed$`;
      const whereObj = (opts.where as Record<string, unknown>) ?? {};
      expect(whereObj[confirmedKey]).toBeUndefined();
    });

    it("empty id array short-circuits to empty result", async () => {
      const { fakeClub } = setupFakeClub([]);
      const filter: ClubMembershipFilterInput = { id: [] };

      const result = await resolver.players(fakeClub, makeListArgs() as never, true, filter);

      expect(result).toEqual([]);
      expect(fakeClub.getPlayers).not.toHaveBeenCalled();
    });

    it("membership filter composes with player-level where", async () => {
      const { fakeClub, getOptions } = setupFakeClub([]);
      const filter: ClubMembershipFilterInput = { membershipType: ["LOAN"] };
      const listArgsWithWhere = makeListArgs({ firstName: { [Op.eq]: "Anna" } });

      await resolver.players(fakeClub, listArgsWithWhere as never, true, filter);

      const opts = getOptions();
      expect(opts.where).toMatchObject({ firstName: { [Op.eq]: "Anna" } });
      const includes = opts.include as Array<Record<string, unknown>>;
      const membershipInclude = includes.find((i) => i["as"] === "ClubPlayerMembership");
      expect(membershipInclude).toBeDefined();
      const where = membershipInclude!["where"] as Record<string, unknown>;
      expect(where["membershipType"]).toEqual({ [Op.in]: ["LOAN"] });
    });

    it("single-query: getPlayers called once for 50-row result", async () => {
      const fiftyPlayers = Array.from({ length: 50 }, (_, i) => ({ id: `player-${i}` }));
      const { fakeClub } = setupFakeClub(fiftyPlayers as unknown[]);
      const filter: ClubMembershipFilterInput = { membershipType: ["NORMAL"] };

      await resolver.players(fakeClub, makeListArgs() as never, true, filter);

      expect(fakeClub.getPlayers).toHaveBeenCalledTimes(1);
    });
  });

  // ---------------------------------------------------------------------------
  // BAD_USER_INPUT — UUID validation (014)
  // ---------------------------------------------------------------------------

  describe("removeClub — UUID validation", () => {
    it("throws BAD_USER_INPUT and logs warn when id is not a UUID", async () => {
      const user = userWithPermission(true);
      const warnSpy = jest.spyOn(Logger.prototype, "warn");

      try {
        await resolver.removeClub(user, "smash-for-fun");
        fail("expected throw");
      } catch (err) {
        const e = err as GraphQLError;
        expect(e).toBeInstanceOf(GraphQLError);
        expect(e.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
        expect(e.extensions["field"]).toBe("id");
        expect(e.extensions["value"]).toBe("smash-for-fun");
      }

      expect(mockTransaction.commit).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ code: ErrorCode.BAD_USER_INPUT, field: "id" })
      );
    });
  });

  // Soft delete (BAD-475): a club with teams is marked deleted; its teams and history stay.
  describe("removeClub — soft delete", () => {
    let countTeams: jest.SpyInstance;
    beforeEach(() => {
      countTeams = jest.spyOn(Team, "count").mockResolvedValue(0 as never);
    });

    it("marks a club without active teams deleted by the admin", async () => {
      const user = userWithPermission(true);
      const destroy = jest.fn();
      jest
        .spyOn(Club, "findByPk")
        .mockResolvedValue({ id: CLUB_UUID, name: "Smash", destroy } as unknown as Club);
      const update = jest.spyOn(Club, "update").mockResolvedValue([1] as never);

      await resolver.removeClub(user, CLUB_UUID);

      // Only active teams count: the default (paranoid) count leaves deleted ones out.
      expect(countTeams).toHaveBeenCalledWith({
        where: { clubId: CLUB_UUID },
        transaction: mockTransaction,
      });

      expect(update).toHaveBeenCalledWith(
        { deletedAt: expect.any(Date), deletedById: user.id },
        { where: { id: [CLUB_UUID] }, transaction: mockTransaction, hooks: false }
      );
      expect(destroy).not.toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    });

    it("refuses a club that still has active teams with CLUB_HAS_ACTIVE_TEAMS", async () => {
      const user = userWithPermission(true);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB_UUID } as unknown as Club);
      countTeams.mockResolvedValue(3 as never);
      const update = jest.spyOn(Club, "update");
      const warnSpy = jest.spyOn(Logger.prototype, "warn");

      await expect(resolver.removeClub(user, CLUB_UUID)).rejects.toMatchObject({
        extensions: { code: ErrorCode.CLUB_HAS_ACTIVE_TEAMS, activeTeamCount: 3 },
      });
      expect(update).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalledTimes(1);
      expect(mockTransaction.commit).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ code: ErrorCode.CLUB_HAS_ACTIVE_TEAMS, activeTeamCount: 3 })
      );
    });

    it("rolls back and logs other failures as errors", async () => {
      const user = userWithPermission(true);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB_UUID } as unknown as Club);
      jest.spyOn(Club, "update").mockRejectedValue(new Error("connection lost"));
      const errorSpy = jest.spyOn(Logger.prototype, "error");

      await expect(resolver.removeClub(user, CLUB_UUID)).rejects.toThrow("connection lost");
      expect(mockTransaction.rollback).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("createClub — input (BAD-477)", () => {
    it("refuses a club without a name as BAD_USER_INPUT on the name field", async () => {
      const create = jest.spyOn(Club, "create");

      await expect(resolver.createClub({ clubId: 30001 } as never)).rejects.toMatchObject({
        extensions: { code: "BAD_USER_INPUT", field: "name" },
      });
      expect(create).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });

  describe("createClub — key of a deleted club (BAD-475)", () => {
    it("refuses the club number of a deleted club, so it is restored instead", async () => {
      const findOne = jest.spyOn(Club, "findOne").mockResolvedValue({ id: "deleted-1" } as Club);
      const create = jest.spyOn(Club, "create");

      await expect(
        resolver.createClub({ name: "Smash", clubId: 30001 } as never)
      ).rejects.toMatchObject({
        extensions: {
          code: "DELETED_RECORD_EXISTS",
          entity: "Club",
          id: "deleted-1",
          field: "clubId",
        },
      });
      // It looks among deleted clubs only, so the query must skip the paranoid filter.
      expect(findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { clubId: 30001, deletedAt: { [Op.ne]: null } },
          paranoid: false,
        })
      );
      expect(create).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalledTimes(1);
    });
  });

  describe("updateClub — UUID validation", () => {
    it("throws BAD_USER_INPUT and logs warn when updateClubData.id is not a UUID", async () => {
      const user = userWithPermission(true);
      const warnSpy = jest.spyOn(Logger.prototype, "warn");

      const input = { id: "smash-for-fun" } as ClubUpdateInput;
      try {
        await resolver.updateClub(user, input);
        fail("expected throw");
      } catch (err) {
        const e = err as GraphQLError;
        expect(e).toBeInstanceOf(GraphQLError);
        expect(e.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
        expect(e.extensions["field"]).toBe("id");
        expect(e.extensions["value"]).toBe("smash-for-fun");
      }

      expect(mockTransaction.commit).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.objectContaining({ code: ErrorCode.BAD_USER_INPUT, field: "id" })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // addPlayerToClub — 5 cases (004)
  // ---------------------------------------------------------------------------

  describe("addPlayerToClub", () => {
    it("throws BAD_USER_INPUT and logs warn when clubId is not a UUID", async () => {
      const user = userWithPermission(true);
      const warnSpy = jest.spyOn(Logger.prototype, "warn");

      try {
        await resolver.addPlayerToClub(user, baseAddInput({ clubId: "smash-for-fun" }));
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

    it("throws CLUB_NOT_FOUND when club is missing (UUID not in DB)", async () => {
      const user = userWithPermission(true);
      const missingUUID = "00000000-0000-0000-0000-000000000000";
      jest.spyOn(Club, "findByPk").mockResolvedValue(null);

      try {
        await resolver.addPlayerToClub(user, baseAddInput({ clubId: missingUUID }));
        fail("expected throw");
      } catch (err) {
        const e = err as GraphQLError;
        expect(e).toBeInstanceOf(GraphQLError);
        expect(e.extensions["code"]).toBe("CLUB_NOT_FOUND");
        expect(e.extensions["clubId"]).toBe(missingUUID);
      }

      expect(mockTransaction.rollback).toHaveBeenCalled();
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });

    it("throws PLAYER_NOT_FOUND when player is missing", async () => {
      const user = userWithPermission(true);
      jest.spyOn(Club, "findByPk").mockResolvedValue(fakeClub());
      jest.spyOn(Player, "findByPk").mockResolvedValue(null);

      try {
        await resolver.addPlayerToClub(user, baseAddInput({ playerId: "missing-player" }));
        fail("expected throw");
      } catch (err) {
        const e = err as GraphQLError;
        expect(e).toBeInstanceOf(GraphQLError);
        expect(e.extensions["code"]).toBe("PLAYER_NOT_FOUND");
        expect(e.extensions["playerId"]).toBe("missing-player");
      }

      expect(mockTransaction.rollback).toHaveBeenCalled();
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });

    it("creates membership and returns alreadyExisted=false on first add", async () => {
      const user = userWithPermission(true);
      const membership = fakeMembership();
      jest.spyOn(Club, "findByPk").mockResolvedValue(fakeClub());
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer());
      jest
        .spyOn(ClubPlayerMembership, "findOrCreate")
        .mockResolvedValue([membership, true] as never);

      const result = await resolver.addPlayerToClub(user, baseAddInput());

      expect(result.alreadyExisted).toBe(false);
      expect(result.id).toBe(MEMBERSHIP_ID);
      expect(result.clubId).toBe(CLUB_UUID);
      expect(result.playerId).toBe(PLAYER_UUID);
      expect(result.membershipType).toBe("NORMAL");
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
      expect(mockTransaction.rollback).not.toHaveBeenCalled();
    });

    it("returns alreadyExisted=true on idempotent re-add", async () => {
      const user = userWithPermission(true);
      const existingMembership = fakeMembership({ id: "existing-membership-uuid" });
      jest.spyOn(Club, "findByPk").mockResolvedValue(fakeClub());
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer());
      jest
        .spyOn(ClubPlayerMembership, "findOrCreate")
        .mockResolvedValue([existingMembership, false] as never);

      const result = await resolver.addPlayerToClub(user, baseAddInput());

      expect(result.alreadyExisted).toBe(true);
      expect(result.id).toBe("existing-membership-uuid");
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
      expect(mockTransaction.rollback).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // updateClubPlayerMembership — 4 cases (004)
  // ---------------------------------------------------------------------------

  describe("updateClubPlayerMembership", () => {
    it("throws MEMBERSHIP_NOT_FOUND when membership is missing", async () => {
      const user = userWithPermission(true);
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(null);

      try {
        await resolver.updateClubPlayerMembership(user, baseUpdateInput({ id: "missing-id" }));
        fail("expected throw");
      } catch (err) {
        const e = err as GraphQLError;
        expect(e).toBeInstanceOf(GraphQLError);
        expect(e.extensions["code"]).toBe("MEMBERSHIP_NOT_FOUND");
        expect(e.extensions["membershipId"]).toBe("missing-id");
      }
    });

    it("allows an admin of the stored club or a global club admin", async () => {
      const MEMBERSHIP_UUID = "0b9e1b8e-6f5a-4c3e-9d2a-1f2e3d4c5b6a";
      jest
        .spyOn(ClubPlayerMembership, "findByPk")
        .mockResolvedValue(fakeMembership({ id: MEMBERSHIP_UUID, clubId: CLUB_UUID }));
      // The clubId in the input does not decide: the stored club does.
      const args = { data: { id: MEMBERSHIP_UUID, clubId: "other-club" } };
      const outcome = (perms: string[]) =>
        authorizationOutcome(ClubsResolver, "updateClubPlayerMembership", {
          args,
          user: testPlayer(perms),
        });

      await expect(
        authorizationOutcome(ClubsResolver, "updateClubPlayerMembership", { args })
      ).resolves.toBe("UNAUTHENTICATED");
      await expect(outcome(["other-club_edit:club"])).resolves.toBe("PERMISSION_DENIED");
      await expect(outcome([`${CLUB_UUID}_edit:club`])).resolves.toBe("allowed");
      await expect(outcome(["edit-any:club"])).resolves.toBe("allowed");
    });

    describe("scope fields (BAD-469)", () => {
      const expectBadInput = async (promise: Promise<unknown>, field: string) => {
        const err = (await promise.then(
          () => undefined,
          (e: unknown) => e
        )) as GraphQLError;
        expect(err).toBeInstanceOf(GraphQLError);
        expect(err.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
        expect(err.extensions["field"]).toBe(field);
      };

      it("refuses moving to another club for a club admin", async () => {
        const membership = fakeMembership({ clubId: CLUB_UUID });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await expectBadInput(
          resolver.updateClubPlayerMembership(
            testPlayer([`${CLUB_UUID}_edit:club`]) as unknown as Player,
            baseUpdateInput({ clubId: "11111111-2222-4333-8444-555555555555" })
          ),
          "clubId"
        );
        expect(membership.update).not.toHaveBeenCalled();
        expect(mockTransaction.commit).not.toHaveBeenCalled();
      });

      it("lets a global club admin move it, and drops the confirmation", async () => {
        const OTHER_CLUB = "11111111-2222-4333-8444-555555555555";
        jest.spyOn(Club, "findByPk").mockResolvedValue(fakeClub(OTHER_CLUB));
        const membership = fakeMembership({ clubId: CLUB_UUID, confirmed: true });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await resolver.updateClubPlayerMembership(
          testPlayer(["edit-any:club"]) as unknown as Player,
          baseUpdateInput({ clubId: OTHER_CLUB })
        );

        expect(membership.update).toHaveBeenCalledWith(
          expect.objectContaining({ clubId: OTHER_CLUB, confirmed: false }),
          expect.anything()
        );
      });

      it("keeps the confirmation on a move by someone with change:transfer", async () => {
        const OTHER_CLUB = "11111111-2222-4333-8444-555555555555";
        jest.spyOn(Club, "findByPk").mockResolvedValue(fakeClub(OTHER_CLUB));
        const membership = fakeMembership({ clubId: CLUB_UUID, confirmed: true });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await resolver.updateClubPlayerMembership(
          testPlayer(["edit-any:club", "change:transfer"]) as unknown as Player,
          baseUpdateInput({ clubId: OTHER_CLUB })
        );

        const changes = (membership.update as jest.Mock).mock.calls[0][0];
        expect(changes).toEqual(expect.objectContaining({ clubId: OTHER_CLUB }));
        expect(changes).not.toHaveProperty("confirmed");
      });

      it("refuses confirming without change:transfer", async () => {
        const membership = fakeMembership({ clubId: CLUB_UUID, confirmed: false });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await expectBadInput(
          resolver.updateClubPlayerMembership(
            testPlayer([`${CLUB_UUID}_edit:club`, "edit-any:club"]) as unknown as Player,
            baseUpdateInput({ confirmed: true })
          ),
          "confirmed"
        );
        expect(membership.update).not.toHaveBeenCalled();
      });

      it("accepts the stored club and confirmation sent back unchanged", async () => {
        // An old row without a confirmation counts as unconfirmed.
        const membership = fakeMembership({
          clubId: CLUB_UUID,
          confirmed: null as unknown as boolean,
        });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await resolver.updateClubPlayerMembership(
          testPlayer([`${CLUB_UUID}_edit:club`]) as unknown as Player,
          baseUpdateInput({ clubId: CLUB_UUID, confirmed: false })
        );

        expect(membership.update).toHaveBeenCalledWith(
          { membershipType: "LOAN" },
          expect.anything()
        );
      });

      it("throws CLUB_NOT_FOUND when moving to an unknown club", async () => {
        const membership = fakeMembership({ clubId: CLUB_UUID });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);
        jest.spyOn(Club, "findByPk").mockResolvedValue(null);

        await expect(
          resolver.updateClubPlayerMembership(
            testPlayer(["edit-any:club"]) as unknown as Player,
            baseUpdateInput({ clubId: "11111111-2222-4333-8444-555555555555" })
          )
        ).rejects.toMatchObject({ extensions: { code: ErrorCode.CLUB_NOT_FOUND } });
        expect(membership.update).not.toHaveBeenCalled();
      });

      it.each([
        ["an earlier start", { start: new Date("2024-09-01") }],
        ["a removed end", { end: null }],
        ["a later end", { end: new Date("2027-06-30") }],
      ])(
        "drops the confirmation of a membership given %s without change:transfer",
        async (_label, dates) => {
          const membership = fakeMembership({
            clubId: CLUB_UUID,
            confirmed: true,
            start: new Date("2025-09-01"),
            end: new Date("2026-06-30"),
          });
          jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

          await resolver.updateClubPlayerMembership(
            testPlayer([`${CLUB_UUID}_edit:club`]) as unknown as Player,
            baseUpdateInput({ ...dates, confirmed: true })
          );

          expect((membership.update as jest.Mock).mock.calls[0][0]).toEqual(
            expect.objectContaining({ ...dates, confirmed: false })
          );
        }
      );

      it("keeps the confirmation when a membership is ended or shortened", async () => {
        const membership = fakeMembership({
          clubId: CLUB_UUID,
          confirmed: true,
          start: new Date("2025-09-01"),
          end: null,
        });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await resolver.updateClubPlayerMembership(
          testPlayer([`${CLUB_UUID}_edit:club`]) as unknown as Player,
          baseUpdateInput({ start: new Date("2025-10-01"), end: new Date("2026-06-30") })
        );

        expect((membership.update as jest.Mock).mock.calls[0][0]).not.toHaveProperty("confirmed");
      });

      it("keeps the confirmation on a longer run by someone with change:transfer", async () => {
        const membership = fakeMembership({
          clubId: CLUB_UUID,
          confirmed: true,
          end: new Date("2026-06-30"),
        });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await resolver.updateClubPlayerMembership(
          testPlayer([`${CLUB_UUID}_edit:club`, "change:transfer"]) as unknown as Player,
          baseUpdateInput({ end: null })
        );

        expect((membership.update as jest.Mock).mock.calls[0][0]).not.toHaveProperty("confirmed");
      });

      it("throws MEMBERSHIP_NOT_FOUND for an id that is not a UUID", async () => {
        const findByPk = jest.spyOn(ClubPlayerMembership, "findByPk");
        await expect(
          resolver.updateClubPlayerMembership(
            testPlayer(["edit-any:club"]) as unknown as Player,
            baseUpdateInput({ id: "not-a-uuid" })
          )
        ).rejects.toMatchObject({ extensions: { code: "MEMBERSHIP_NOT_FOUND" } });
        expect(findByPk).not.toHaveBeenCalled();
      });

      it("never writes the player", async () => {
        const membership = fakeMembership({ clubId: CLUB_UUID });
        jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

        await resolver.updateClubPlayerMembership(
          testPlayer([`${CLUB_UUID}_edit:club`]) as unknown as Player,
          { ...baseUpdateInput(), playerId: "someone-else" } as ClubPlayerMembershipUpdateInput
        );

        expect((membership.update as jest.Mock).mock.calls[0][0]).not.toHaveProperty("playerId");
      });
    });

    it("successful update commits transaction and returns true", async () => {
      const user = userWithPermission(true);
      const membership = fakeMembership();
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

      const result = await resolver.updateClubPlayerMembership(user, baseUpdateInput());

      expect(membership.update).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
      expect(mockTransaction.rollback).not.toHaveBeenCalled();
      expect(result).toBe(true);
    });

    it("rolls back when update throws", async () => {
      const user = userWithPermission(true);
      const membership = fakeMembership({
        update: jest.fn().mockRejectedValue(new Error("boom")) as never,
      } as Partial<ClubPlayerMembership>);
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

      await expect(resolver.updateClubPlayerMembership(user, baseUpdateInput())).rejects.toThrow(
        "boom"
      );

      expect(mockTransaction.rollback).toHaveBeenCalled();
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // removePlayerFromClub — 4 cases (004)
  // ---------------------------------------------------------------------------

  describe("confirmClubPlayerMembership (BAD-469)", () => {
    const MEMBERSHIP_UUID = "0b9e1b8e-6f5a-4c3e-9d2a-1f2e3d4c5b6a";

    it("needs change:transfer", async () => {
      const args = { id: MEMBERSHIP_UUID };
      await expect(
        authorizationOutcome(ClubsResolver, "confirmClubPlayerMembership", {
          args,
          user: testPlayer([`${CLUB_UUID}_edit:club`, "edit-any:club"]),
        })
      ).resolves.toBe("PERMISSION_DENIED");
      await expect(
        authorizationOutcome(ClubsResolver, "confirmClubPlayerMembership", {
          args,
          user: testPlayer(["change:transfer"]),
        })
      ).resolves.toBe("allowed");
    });

    it("confirms the membership", async () => {
      const membership = fakeMembership({ id: MEMBERSHIP_UUID, confirmed: false });
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

      await expect(resolver.confirmClubPlayerMembership(MEMBERSHIP_UUID)).resolves.toBe(true);

      expect(membership.update).toHaveBeenCalledWith({ confirmed: true }, expect.anything());
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
    });

    it("does nothing for a confirmed membership", async () => {
      const membership = fakeMembership({ id: MEMBERSHIP_UUID, confirmed: true });
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

      await expect(resolver.confirmClubPlayerMembership(MEMBERSHIP_UUID)).resolves.toBe(true);
      expect(membership.update).not.toHaveBeenCalled();
    });

    it("throws MEMBERSHIP_NOT_FOUND for an unknown id", async () => {
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(null);
      const err = (await resolver.confirmClubPlayerMembership(MEMBERSHIP_UUID).then(
        () => undefined,
        (e: unknown) => e
      )) as GraphQLError;
      expect(err.extensions["code"]).toBe("MEMBERSHIP_NOT_FOUND");
    });
  });

  describe("removePlayerFromClub", () => {
    it("throws MEMBERSHIP_NOT_FOUND when membership is missing", async () => {
      const user = userWithPermission(true);
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(null);

      try {
        await resolver.removePlayerFromClub(user, "missing-id");
        fail("expected throw");
      } catch (err) {
        const e = err as GraphQLError;
        expect(e).toBeInstanceOf(GraphQLError);
        expect(e.extensions["code"]).toBe("MEMBERSHIP_NOT_FOUND");
        expect(e.extensions["membershipId"]).toBe("missing-id");
      }
    });

    it("successful destroy commits transaction and returns true", async () => {
      const user = userWithPermission(true);
      const membership = fakeMembership();
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

      const result = await resolver.removePlayerFromClub(user, "membership-uuid");

      expect(membership.destroy).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalledTimes(1);
      expect(mockTransaction.rollback).not.toHaveBeenCalled();
      expect(result).toBe(true);
    });

    it("rolls back when destroy throws", async () => {
      const user = userWithPermission(true);
      const membership = fakeMembership({
        destroy: jest.fn().mockRejectedValue(new Error("destroy-error")) as never,
      } as Partial<ClubPlayerMembership>);
      jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(membership);

      await expect(resolver.removePlayerFromClub(user, "membership-uuid")).rejects.toThrow(
        "destroy-error"
      );

      expect(mockTransaction.rollback).toHaveBeenCalled();
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });
  });
});

describe("ClubsResolver authorization (declared policies)", () => {
  const CLUB = "11111111-1111-4111-8111-111111111111";
  const MEMBERSHIP = "22222222-2222-4222-8222-222222222222";

  it("removeClub needs remove:club", async () => {
    const call = (user?: unknown) =>
      authorizationOutcome(ClubsResolver, "removeClub", { user, args: { id: CLUB } });
    await expect(call()).resolves.toBe("UNAUTHENTICATED");
    await expect(call(testPlayer([`${CLUB}_edit:club`, "edit-any:club"]))).resolves.toBe(
      "PERMISSION_DENIED"
    );
    await expect(call(testPlayer(["remove:club"]))).resolves.toBe("allowed");
  });

  describe.each([
    ["updateClub", { data: { id: CLUB } }],
    ["addPlayerToClub", { data: { clubId: CLUB, playerId: "p" } }],
    ["removePlayerFromClub", { id: MEMBERSHIP }],
  ] as const)("%s needs edit:club of the club, or edit-any:club", (method, args) => {
    const call = (user?: unknown) => authorizationOutcome(ClubsResolver, method, { user, args });

    beforeEach(() => {
      jest
        .spyOn(ClubPlayerMembership, "findByPk")
        .mockResolvedValue({ id: MEMBERSHIP, clubId: CLUB } as never);
    });
    afterEach(() => jest.restoreAllMocks());

    it("refuses anonymous callers and other clubs' admins", async () => {
      await expect(call()).resolves.toBe("UNAUTHENTICATED");
      await expect(call(testPlayer([]))).resolves.toBe("PERMISSION_DENIED");
      await expect(call(testPlayer(["other-club_edit:club"]))).resolves.toBe("PERMISSION_DENIED");
      await expect(call(testPlayer(["edit:club"]))).resolves.toBe("PERMISSION_DENIED");
    });

    it("allows the club's admin and a global club admin", async () => {
      await expect(call(testPlayer([`${CLUB}_edit:club`]))).resolves.toBe("allowed");
      await expect(call(testPlayer(["edit-any:club"]))).resolves.toBe("allowed");
    });
  });

  it("removePlayerFromClub uses the stored club of the membership", async () => {
    jest.spyOn(ClubPlayerMembership, "findByPk").mockResolvedValue(null);
    await expect(
      authorizationOutcome(ClubsResolver, "removePlayerFromClub", {
        user: testPlayer([`${CLUB}_edit:club`]),
        args: { id: MEMBERSHIP },
      })
    ).resolves.toBe("PERMISSION_DENIED");
    jest.restoreAllMocks();
  });

  it.each([
    ["createClub", ["add:club"]],
    ["confirmClubPlayerMembership", ["change:transfer"]],
  ] as const)("%s needs one of %j", async (method, permissions) => {
    await expectRequiresAny(ClubsResolver, method, permissions);
  });
});
