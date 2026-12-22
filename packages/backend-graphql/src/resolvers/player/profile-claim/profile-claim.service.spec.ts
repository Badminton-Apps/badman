import { Auth0UserinfoService, CurrentLogin } from "@badman/backend-authorization";
import {
  ClubPlayerMembership,
  Player,
  ProfileClaimRequest,
  ProfileClaimRequestStatus,
} from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { Op, UniqueConstraintError } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { LoggingAction } from "@badman/utils";
import { AuditService } from "@badman/backend-database";
import { ProfileClaimService } from "./profile-claim.service";
import { ProfileClaimStatus } from "./profile-claim.types";

const P1 = "6f1c2c4e-1f0a-4b7e-9c3d-0a1b2c3d4e5f";
const P2 = "7a2d3e4f-2b1c-4c8d-8e9f-1b2c3d4e5f60";
const R1 = "8b3e4f50-3c2d-4d9e-9fa0-2c3d4e5f6071";

const transaction = { LOCK: { UPDATE: "UPDATE" } };
const query = jest.fn();
const sequelize = {
  transaction: jest.fn(async (run: (t: unknown) => unknown) => run(transaction)),
  query,
} as unknown as Sequelize;

function login(overrides: Partial<CurrentLogin> = {}): CurrentLogin {
  return { sub: "auth0|new", accessToken: "token", ...overrides };
}

function codeOf(error: unknown) {
  return error instanceof GraphQLError ? error.extensions : undefined;
}

/** The login lock was taken inside the transaction before anything was linked. */
function expectLoginLocked(sub: string) {
  expect(query).toHaveBeenCalledWith(expect.stringContaining("pg_advisory_xact_lock"), {
    replacements: { key: `profile-claim:${sub}` },
    transaction,
  });
}

describe("ProfileClaimService", () => {
  let userinfo: { emailOf: jest.Mock };
  let service: ProfileClaimService;
  let audit: jest.SpyInstance;

  beforeEach(() => {
    query.mockReset();
    audit = jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
    userinfo = { emailOf: jest.fn() };
    service = new ProfileClaimService(sequelize, userinfo as unknown as Auth0UserinfoService);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("claim", () => {
    function profile(values: Partial<Player>) {
      jest
        .spyOn(Player, "findByPk")
        .mockResolvedValue({ id: P1, email: " Jan@Club.be ", sub: null, ...values } as Player);
    }

    it("links the profile when Auth0 reports a verified, matching email", async () => {
      profile({});
      userinfo.emailOf.mockResolvedValue({ email: "jan@club.BE", emailVerified: true });
      jest.spyOn(Player, "findOne").mockResolvedValue(null);
      const update = jest.spyOn(Player, "update").mockResolvedValue([1] as never);
      const closeRequests = jest
        .spyOn(ProfileClaimRequest, "update")
        .mockResolvedValue([0] as never);

      const result = await service.claim(login(), P1);

      expect(result.status).toBe(ProfileClaimStatus.LINKED);
      expect(result.player?.id).toBe(P1);
      expect(userinfo.emailOf).toHaveBeenCalledWith("token");
      expectLoginLocked("auth0|new");

      // Only a free profile is written.
      const [values, options] = update.mock.calls[0];
      expect(values).toEqual({ sub: "auth0|new" });
      const where = options.where as Record<string | symbol, unknown>;
      expect(where["id"]).toBe(P1);
      expect(where[Op.or]).toEqual([{ sub: { [Op.is]: null } }, { sub: "" }]);
      expect(options.transaction).toBe(transaction);

      // Requests that can no longer be approved are closed.
      const closeWhere = closeRequests.mock.calls[0][1].where as Record<string | symbol, unknown>;
      expect(closeWhere["status"]).toBe(ProfileClaimRequestStatus.PENDING);
      expect(closeWhere[Op.or]).toEqual([{ sub: "auth0|new" }, { playerId: P1 }]);
    });

    it("records the link in the same transaction (BAD-473)", async () => {
      profile({});
      userinfo.emailOf.mockResolvedValue({ email: "jan@club.be", emailVerified: true });
      jest.spyOn(Player, "findOne").mockResolvedValue(null);
      jest.spyOn(Player, "update").mockResolvedValue([1] as never);
      jest.spyOn(ProfileClaimRequest, "update").mockResolvedValue([0] as never);

      await service.claim(login(), P1);

      expect(audit).toHaveBeenCalledWith(
        {
          action: LoggingAction.ProfileClaimed,
          actorId: P1,
          entity: "Player",
          id: P1,
          after: { linkedBy: "verified email", sub: "auth0|new" },
        },
        transaction
      );
    });

    it.each([
      ["unverified", { email: "jan@club.be", emailVerified: false }, { email: "jan@club.be" }],
      ["different", { email: "other@club.be", emailVerified: true }, { email: "jan@club.be" }],
      ["no profile email", { email: "jan@club.be", emailVerified: true }, { email: null }],
    ])("files a pending request when the email is %s", async (_case, reported, values) => {
      profile(values as Partial<Player>);
      userinfo.emailOf.mockResolvedValue(reported);
      jest.spyOn(ProfileClaimRequest, "findOne").mockResolvedValue(null);
      const create = jest
        .spyOn(ProfileClaimRequest, "create")
        .mockResolvedValue({ id: R1 } as ProfileClaimRequest);
      const update = jest.spyOn(Player, "update");

      const result = await service.claim(login(), P1);

      expect(result).toEqual({ status: ProfileClaimStatus.PENDING, requestId: R1 });
      // The approver sees whether Auth0 verified the email.
      expect(create).toHaveBeenCalledWith({
        sub: "auth0|new",
        playerId: P1,
        email: reported.email,
        emailVerified: reported.emailVerified,
      });
      expect(update).not.toHaveBeenCalled();
    });

    it("returns the login's existing pending request for the same profile", async () => {
      profile({ email: "jan@club.be" });
      userinfo.emailOf.mockResolvedValue({ email: undefined, emailVerified: false });
      jest
        .spyOn(ProfileClaimRequest, "findOne")
        .mockResolvedValue({ id: "existing", playerId: P1 } as ProfileClaimRequest);
      const create = jest.spyOn(ProfileClaimRequest, "create");

      await expect(service.claim(login(), P1)).resolves.toEqual({
        status: ProfileClaimStatus.PENDING,
        requestId: "existing",
      });
      expect(create).not.toHaveBeenCalled();
    });

    it("refuses a second pending claim for another profile", async () => {
      profile({ email: null });
      userinfo.emailOf.mockResolvedValue({ email: undefined, emailVerified: false });
      jest
        .spyOn(ProfileClaimRequest, "findOne")
        .mockResolvedValue({ id: "existing", playerId: P2 } as ProfileClaimRequest);

      const error = await service.claim(login(), P1).catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "playerId" });
    });

    it("returns the kept request when a concurrent claim won the unique index", async () => {
      profile({ email: null });
      userinfo.emailOf.mockResolvedValue({ email: undefined, emailVerified: false });
      jest
        .spyOn(ProfileClaimRequest, "findOne")
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: "kept", playerId: P1 } as ProfileClaimRequest);
      jest.spyOn(ProfileClaimRequest, "create").mockRejectedValue(new UniqueConstraintError({}));

      await expect(service.claim(login(), P1)).resolves.toEqual({
        status: ProfileClaimStatus.PENDING,
        requestId: "kept",
      });
    });

    it("refuses a login that already has a profile", async () => {
      const error = await service
        .claim(login({ player: { id: "mine" } as Player }), P1)
        .catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "playerId" });
    });

    it("refuses a profile linked to another login, without asking Auth0", async () => {
      profile({ sub: "auth0|other" });

      const error = await service.claim(login(), P1).catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "playerId" });
      expect(userinfo.emailOf).not.toHaveBeenCalled();
    });

    it("refuses when the login got a profile between the check and the write", async () => {
      profile({ email: "jan@club.be" });
      userinfo.emailOf.mockResolvedValue({ email: "jan@club.be", emailVerified: true });
      jest.spyOn(Player, "findOne").mockResolvedValue({ id: "other" } as Player);
      const update = jest.spyOn(Player, "update");

      const error = await service.claim(login(), P1).catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "playerId" });
      expect(update).not.toHaveBeenCalled();
    });

    it("refuses when someone linked the profile between the check and the write", async () => {
      profile({ email: "jan@club.be" });
      userinfo.emailOf.mockResolvedValue({ email: "jan@club.be", emailVerified: true });
      jest.spyOn(Player, "findOne").mockResolvedValue(null);
      jest.spyOn(Player, "update").mockResolvedValue([0] as never);

      const error = await service.claim(login(), P1).catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "playerId" });
    });

    it("returns NOT_FOUND for an unknown or malformed profile id", async () => {
      const findByPk = jest.spyOn(Player, "findByPk").mockResolvedValue(null);

      expect(codeOf(await service.claim(login(), P2).catch((e) => e))).toEqual({
        code: "NOT_FOUND",
        entity: "Player",
        id: P2,
      });
      expect(codeOf(await service.claim(login(), "nope").catch((e) => e))).toMatchObject({
        code: "NOT_FOUND",
      });
      expect(findByPk).toHaveBeenCalledTimes(1);
    });
  });

  describe("decide", () => {
    const decider = { id: "admin" } as Player;

    function request(values: Partial<ProfileClaimRequest>) {
      const row = {
        id: R1,
        sub: "auth0|new",
        playerId: P1,
        status: ProfileClaimRequestStatus.PENDING,
        update: jest.fn(async (changes: object) => Object.assign(row, changes)),
        ...values,
      };
      jest.spyOn(ProfileClaimRequest, "findByPk").mockResolvedValue(row as never);
      return row;
    }

    it("approving locks the login, links the profile and records who decided", async () => {
      const row = request({});
      jest.spyOn(Player, "findOne").mockResolvedValue(null);
      const update = jest.spyOn(Player, "update").mockResolvedValue([1] as never);
      const closeOthers = jest.spyOn(ProfileClaimRequest, "update").mockResolvedValue([0] as never);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: P1 } as Player);

      await service.decide(R1, true, decider);

      expectLoginLocked("auth0|new");
      expect(query).toHaveBeenCalledTimes(1);
      expect(update.mock.calls[0][0]).toEqual({ sub: "auth0|new" });
      const closeWhere = closeOthers.mock.calls[0][1].where as { id: Record<symbol, string> };
      expect(closeWhere.id[Op.ne]).toBe(R1);
      expect(row.update).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ProfileClaimRequestStatus.APPROVED,
          decidedById: "admin",
          decidedAt: expect.any(Date),
        }),
        { transaction }
      );
    });

    it.each([
      [true, ProfileClaimRequestStatus.APPROVED],
      [false, ProfileClaimRequestStatus.REJECTED],
    ])(
      "records the decision (approve: %s) in the same transaction (BAD-473)",
      async (approve, status) => {
        request({});
        jest.spyOn(Player, "findOne").mockResolvedValue(null);
        jest.spyOn(Player, "update").mockResolvedValue([1] as never);
        jest.spyOn(ProfileClaimRequest, "update").mockResolvedValue([0] as never);
        jest.spyOn(Player, "findByPk").mockResolvedValue({ id: P1 } as Player);

        await service.decide(R1, approve, decider);

        // An approval links the profile; only the decision is recorded, not a second claim.
        expect(audit).toHaveBeenCalledTimes(1);
        expect(audit).toHaveBeenCalledWith(
          {
            action: LoggingAction.ProfileClaimDecided,
            actorId: "admin",
            entity: "ProfileClaimRequest",
            id: R1,
            before: { status: ProfileClaimRequestStatus.PENDING },
            after: { status, playerId: P1, sub: "auth0|new" },
          },
          transaction
        );
      }
    );

    it("rejecting leaves the profile alone", async () => {
      const row = request({});
      const update = jest.spyOn(Player, "update");

      await service.decide(R1, false, decider);

      expect(update).not.toHaveBeenCalled();
      expect(row.update).toHaveBeenCalledWith(
        expect.objectContaining({
          status: ProfileClaimRequestStatus.REJECTED,
          decidedById: "admin",
        }),
        { transaction }
      );
    });

    it("refuses a request that was already decided", async () => {
      request({ status: ProfileClaimRequestStatus.REJECTED });

      const error = await service.decide(R1, true, decider).catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "id" });
    });

    it("refuses to approve a request whose profile no longer exists", async () => {
      const row = request({ playerId: null });
      const update = jest.spyOn(Player, "update");

      const error = await service.decide(R1, true, decider).catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "id" });
      expect(update).not.toHaveBeenCalled();
      expect(row.update).not.toHaveBeenCalled();
    });

    it("refuses to approve when the login got a profile in the meantime", async () => {
      const row = request({});
      jest.spyOn(Player, "findOne").mockResolvedValue({ id: "other" } as Player);

      const error = await service.decide(R1, true, decider).catch((e) => e);

      expect(codeOf(error)).toEqual({ code: "BAD_USER_INPUT", field: "playerId" });
      expect(row.update).not.toHaveBeenCalled();
    });

    it("returns NOT_FOUND for an unknown or malformed request id", async () => {
      jest.spyOn(ProfileClaimRequest, "findByPk").mockResolvedValue(null);

      for (const id of [R1, "nope"]) {
        const error = await service.decide(id, true, decider).catch((e) => e);
        expect(codeOf(error)).toMatchObject({ code: "NOT_FOUND", entity: "ProfileClaimRequest" });
      }
    });
  });

  describe("requestsFor", () => {
    function caller(permissions: string[]) {
      return {
        id: "admin",
        hasAnyPermission: async (required: string[]) =>
          required.some((p) => permissions.includes(p)),
        getPermissions: async () => permissions,
      } as unknown as Player;
    }

    it("gives a global admin every request with the status", async () => {
      const findAll = jest.spyOn(ProfileClaimRequest, "findAll").mockResolvedValue([]);

      await service.requestsFor(caller(["edit-any:player"]));

      expect(findAll.mock.calls[0][0]?.where).toEqual({
        status: ProfileClaimRequestStatus.PENDING,
      });
    });

    it("gives a club admin the requests for the club's confirmed, current members", async () => {
      const memberships = jest
        .spyOn(ClubPlayerMembership, "findAll")
        .mockResolvedValue([{ playerId: P1 }, { playerId: P2 }] as ClubPlayerMembership[]);
      const findAll = jest.spyOn(ProfileClaimRequest, "findAll").mockResolvedValue([]);

      await service.requestsFor(
        caller(["club-1_edit:club", "edit:faq"]),
        ProfileClaimRequestStatus.APPROVED
      );

      const where = memberships.mock.calls[0][0]?.where as Record<string | symbol, unknown> & {
        clubId: Record<symbol, string[]>;
        start: Record<symbol, Date>;
      };
      expect(where.clubId[Op.in]).toEqual(["club-1"]);
      expect(where["confirmed"]).toBe(true);
      expect(where.start[Op.lte]).toBeInstanceOf(Date);
      expect(where[Op.or]).toEqual([{ end: null }, { end: { [Op.gt]: expect.any(Date) } }]);

      const requestWhere = findAll.mock.calls[0][0]?.where as {
        status: string;
        playerId: Record<symbol, string[]>;
      };
      expect(requestWhere.status).toBe(ProfileClaimRequestStatus.APPROVED);
      expect(requestWhere.playerId[Op.in]).toEqual([P1, P2]);
    });

    it("gives anyone else nothing, without querying requests", async () => {
      const findAll = jest.spyOn(ProfileClaimRequest, "findAll");

      await expect(service.requestsFor(caller(["edit:faq"]))).resolves.toEqual([]);
      expect(findAll).not.toHaveBeenCalled();
    });
  });
});
