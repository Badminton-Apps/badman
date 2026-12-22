import { Test, TestingModule } from "@nestjs/testing";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { Sequelize } from "sequelize-typescript";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import {
  Club,
  EventCompetition,
  EventTournament,
  Player,
  Role,
  Team,
} from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { AuditService } from "@badman/backend-database";
import { RoleResolver } from "./role.resolver";

describe("RoleResolver", () => {
  let resolver: RoleResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock; LOCK: { UPDATE: string } };
  let audit: jest.SpyInstance;

  const buildUser = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  const fakeRole = {
    id: "role-uuid",
    linkId: "club-uuid",
    linkType: "club",
    update: jest.fn(),
    setClaims: jest.fn(),
    destroy: jest.fn(),
    addPlayer: jest.fn(),
    addPlayers: jest.fn(),
    removePlayer: jest.fn(),
    getClaims: jest.fn().mockResolvedValue([]),
    getPlayers: jest.fn().mockResolvedValue([]),
    hasPlayer: jest.fn().mockResolvedValue(false),
  } as unknown as Role;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: "UPDATE" } };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RoleResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
      ],
    }).compile();

    resolver = module.get<RoleResolver>(RoleResolver);
    audit = jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("role (query)", () => {
    it("returns role by id", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(fakeRole);
      expect(await resolver.role("role-uuid")).toBe(fakeRole);
    });

    it("throws NotFoundException when role not found", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(null);
      await expect(resolver.role("missing")).rejects.toThrow(NotFoundException);
    });
  });

  describe("roles (query)", () => {
    it("returns list of roles", async () => {
      const list = [fakeRole] as unknown as Role[];
      jest.spyOn(Role, "findAll").mockResolvedValue(list);
      expect(await resolver.roles({} as any)).toEqual(list);
    });
  });

  describe("players (field)", () => {
    const members = [{ id: "member-1" }] as unknown as Player[];

    const viewerWith = (permissions: string[]) =>
      ({
        id: "user-uuid",
        hasAnyPermission: jest.fn(async (required: string[]) =>
          required.some((permission) => permissions.includes(permission))
        ),
      }) as unknown as Player;

    const roleOf = (linkType: string) =>
      ({
        ...fakeRole,
        linkId: "link-uuid",
        linkType,
        getPlayers: jest.fn().mockResolvedValue(members),
      }) as unknown as Role;

    it.each([
      ["an anonymous caller", []],
      ["another player", ["other-club_edit:club", "other-club_edit:role"]],
      ["a competition admin on a club role", ["edit:competition"]],
      ["the role admin of another competition", ["other-event_edit:role"]],
    ])("are empty for %s, without reading them", async (_who, permissions) => {
      const role = roleOf("club");

      expect(await resolver.players(viewerWith(permissions), role, {} as any)).toEqual([]);
      expect(role.getPlayers).not.toHaveBeenCalled();
    });

    it.each([
      ["club", "edit:claims"],
      ["club", "link-uuid_edit:role"],
      ["club", "link-uuid_edit:club"],
      ["club", "edit-any:club"],
      ["team", "link-uuid_edit:role"],
      ["team", "link-uuid_edit:team"],
      ["competition", "link-uuid_edit:role"],
      ["competition", "link-uuid_edit:competition"],
      ["competition", "edit:competition"],
    ])("of a %s role are returned to a holder of %s", async (linkType, permission) => {
      expect(await resolver.players(viewerWith([permission]), roleOf(linkType), {} as any)).toBe(
        members
      );
    });
  });

  describe("updateRole (mutation)", () => {
    it("throws NotFoundException when role not found", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(null);
      await expect(resolver.updateRole(buildUser(true), { id: "missing" } as any)).rejects.toThrow(
        NotFoundException
      );
    });

    it("updates role and commits on success", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(fakeRole);
      (fakeRole.update as jest.Mock).mockResolvedValue(fakeRole);
      (fakeRole.setClaims as jest.Mock).mockResolvedValue(undefined);
      const result = await resolver.updateRole(buildUser(true), {
        id: "role-uuid",
        claims: [{ id: "c1" }],
      } as any);
      expect(fakeRole.update).toHaveBeenCalled();
      expect(fakeRole.setClaims).toHaveBeenCalledWith(["c1"], { transaction: mockTransaction });
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(fakeRole);
    });

    it("rolls back on error", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(fakeRole);
      (fakeRole.update as jest.Mock).mockRejectedValue(new Error("db fail"));
      await expect(
        resolver.updateRole(buildUser(true), { id: "role-uuid", claims: [] } as any)
      ).rejects.toThrow("db fail");
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });

  describe("updateRole scope fields (BAD-469)", () => {
    const freshRole = (overrides: Partial<Role> = {}) =>
      ({
        id: "role-uuid",
        linkId: "club-uuid",
        linkType: "club",
        locked: false,
        update: jest.fn().mockResolvedValue(undefined),
        setClaims: jest.fn().mockResolvedValue(undefined),
        getClaims: jest.fn().mockResolvedValue([]),
        ...overrides,
      }) as unknown as Role & { update: jest.Mock; setClaims: jest.Mock };
    const clubRoleAdmin = () => testPlayer(["club-uuid_edit:role"]) as unknown as Player;

    it("refuses locking a role without edit:claims", async () => {
      const role = freshRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await expect(
        resolver.updateRole(clubRoleAdmin(), { id: "role-uuid", locked: true, claims: [] })
      ).rejects.toMatchObject({ extensions: { code: "BAD_USER_INPUT", field: "locked" } });
      expect(role.update).not.toHaveBeenCalled();
    });

    it("lets an edit:claims holder lock a role", async () => {
      const role = freshRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await resolver.updateRole(
        testPlayer(["club-uuid_edit:role", "edit:claims"]) as unknown as Player,
        {
          id: "role-uuid",
          locked: true,
          claims: [],
        }
      );
      expect(role.update).toHaveBeenCalledWith({ locked: true }, expect.anything());
    });

    it("accepts the stored lock sent back unchanged", async () => {
      const role = freshRole({ locked: false });
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await resolver.updateRole(clubRoleAdmin(), {
        id: "role-uuid",
        name: "Board",
        locked: false,
        claims: [],
      });
      expect(role.update).toHaveBeenCalledWith({ name: "Board" }, expect.anything());
    });

    it("never writes what the role is linked to", async () => {
      const role = freshRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await resolver.updateRole(clubRoleAdmin(), {
        id: "role-uuid",
        name: "Board",
        linkId: "other-club",
        linkType: "team",
        claims: [],
      } as never);
      expect(role.update).toHaveBeenCalledWith({ name: "Board" }, expect.anything());
    });

    it("keeps the claims when none are sent", async () => {
      const role = freshRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await resolver.updateRole(clubRoleAdmin(), { id: "role-uuid", name: "Board" });
      expect(role.setClaims).not.toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalled();
    });
  });

  describe("locked roles (BAD-471)", () => {
    // A locked role is a predefined system role: only claim admins (`edit:claims`)
    // change or delete it; club admins may add and remove members, but not the last.
    const lockedRole = (members = 2) =>
      ({
        id: "role-uuid",
        linkId: "club-uuid",
        linkType: "club",
        locked: true,
        update: jest.fn().mockResolvedValue(undefined),
        setClaims: jest.fn().mockResolvedValue(undefined),
        getClaims: jest.fn().mockResolvedValue([]),
        getPlayers: jest.fn().mockResolvedValue([]),
        destroy: jest.fn().mockResolvedValue(undefined),
        addPlayer: jest.fn().mockResolvedValue(undefined),
        removePlayer: jest.fn().mockResolvedValue(undefined),
        countPlayer: jest.fn().mockResolvedValue(members),
        hasPlayer: jest.fn().mockResolvedValue(true),
      }) as unknown as Role & Record<string, jest.Mock>;
    const clubAdmin = () => testPlayer(["club-uuid_edit:role"]) as unknown as Player;
    const claimAdmin = () =>
      testPlayer(["club-uuid_edit:role", "edit:claims"]) as unknown as Player;

    it("refuses a club admin who renames a locked role", async () => {
      const role = lockedRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await expect(
        resolver.updateRole(clubAdmin(), { id: "role-uuid", name: "Renamed" })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(role.update).not.toHaveBeenCalled();
    });

    it("refuses a club admin who changes the claims of a locked role", async () => {
      const role = lockedRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await expect(
        resolver.updateRole(clubAdmin(), { id: "role-uuid", claims: [] })
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(role.setClaims).not.toHaveBeenCalled();
    });

    it("lets a claim admin change a locked role", async () => {
      const role = lockedRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await resolver.updateRole(claimAdmin(), { id: "role-uuid", name: "Renamed", claims: [] });
      expect(role.update).toHaveBeenCalledWith({ name: "Renamed" }, expect.anything());
      expect(role.setClaims).toHaveBeenCalled();
    });

    it("refuses a club admin who deletes a locked role", async () => {
      const role = lockedRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await expect(resolver.deleteRole(clubAdmin(), "role-uuid")).rejects.toBeInstanceOf(
        ForbiddenException
      );
      expect(role.destroy).not.toHaveBeenCalled();
    });

    it("lets a claim admin delete a locked role", async () => {
      const role = lockedRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await expect(resolver.deleteRole(claimAdmin(), "role-uuid")).resolves.toBe(true);
      expect(role.destroy).toHaveBeenCalled();
    });

    it("lets a club admin add a member to a locked role", async () => {
      const role = lockedRole();
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await expect(resolver.addPlayerToRole(clubAdmin(), "role-uuid", "p1")).resolves.toBe(true);
      expect(role.addPlayer).toHaveBeenCalled();
    });

    it("lets a club admin remove a member while others remain", async () => {
      const role = lockedRole(2);
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await expect(resolver.removePlayerFromRole(clubAdmin(), "role-uuid", "p1")).resolves.toBe(
        true
      );
      expect(role.removePlayer).toHaveBeenCalled();
    });

    it("refuses a club admin who removes the last member of a locked role", async () => {
      const role = lockedRole(1);
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await expect(
        resolver.removePlayerFromRole(clubAdmin(), "role-uuid", "p1")
      ).rejects.toMatchObject({ extensions: { code: "BAD_USER_INPUT", field: "playerId" } });
      expect(role.removePlayer).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("locks the role row before counting its members", async () => {
      const role = lockedRole(2);
      const findByPk = jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await resolver.removePlayerFromRole(clubAdmin(), "role-uuid", "p1");
      expect(findByPk).toHaveBeenCalledWith("role-uuid", {
        transaction: mockTransaction,
        lock: "UPDATE",
      });
    });

    it("does nothing for a player who is not a member of the locked role", async () => {
      const role = lockedRole(1);
      (role.hasPlayer as jest.Mock).mockResolvedValue(false);
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p2" } as Player);

      await expect(resolver.removePlayerFromRole(clubAdmin(), "role-uuid", "p2")).resolves.toBe(
        true
      );
      expect(role.removePlayer).not.toHaveBeenCalled();
    });

    it("refuses a club admin who creates a locked role", async () => {
      const create = jest.spyOn(Role, "create");
      await expect(
        resolver.createRole(clubAdmin(), {
          name: "Board",
          linkId: "club-uuid",
          linkType: "club",
          locked: true,
          claims: [],
        } as never)
      ).rejects.toMatchObject({ extensions: { code: "BAD_USER_INPUT", field: "locked" } });
      expect(create).not.toHaveBeenCalled();
    });

    it("lets a claim admin create a locked role", async () => {
      const created = { setClaims: jest.fn().mockResolvedValue(undefined) } as unknown as Role;
      jest.spyOn(Role, "create").mockResolvedValue(created);
      await expect(
        resolver.createRole(claimAdmin(), {
          name: "Board",
          linkId: "club-uuid",
          linkType: "club",
          locked: true,
          claims: [],
        } as never)
      ).resolves.toBe(created);
    });

    it("lets a claim admin remove the last member of a locked role", async () => {
      const role = lockedRole(1);
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await expect(resolver.removePlayerFromRole(claimAdmin(), "role-uuid", "p1")).resolves.toBe(
        true
      );
    });
  });

  describe("relinkRole (BAD-469)", () => {
    const ROLE = "11111111-2222-4333-8444-555555555555";
    const CLUB = "22222222-3333-4444-8555-666666666666";

    it("needs edit:claims", async () => {
      const args = { roleId: ROLE, linkId: CLUB };
      await expect(
        authorizationOutcome(RoleResolver, "relinkRole", {
          args,
          user: testPlayer(["edit-any:club", `${CLUB}_edit:role`]),
        })
      ).resolves.toBe("PERMISSION_DENIED");
      await expect(
        authorizationOutcome(RoleResolver, "relinkRole", {
          args,
          user: testPlayer(["edit:claims"]),
        })
      ).resolves.toBe("allowed");
    });

    it("links the role to another club", async () => {
      const role = { id: ROLE, linkType: "club", update: jest.fn() } as unknown as Role;
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB } as Club);

      await expect(resolver.relinkRole(buildUser(true), ROLE, CLUB)).resolves.toBe(role);
      expect(role.update).toHaveBeenCalledWith({ linkId: CLUB }, expect.anything());
      expect(mockTransaction.commit).toHaveBeenCalled();
    });

    it("refuses an id that is not of the role's link type", async () => {
      const role = { id: ROLE, linkType: "club", update: jest.fn() } as unknown as Role;
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);
      jest.spyOn(Club, "findByPk").mockResolvedValue(null);

      await expect(resolver.relinkRole(buildUser(true), ROLE, CLUB)).rejects.toMatchObject({
        extensions: { code: "BAD_USER_INPUT", field: "linkId" },
      });
      expect(role.update).not.toHaveBeenCalled();
    });

    it("refuses a global role", async () => {
      const role = { id: ROLE, linkType: "global", update: jest.fn() } as unknown as Role;
      jest.spyOn(Role, "findByPk").mockResolvedValue(role);

      await expect(resolver.relinkRole(buildUser(true), ROLE, CLUB)).rejects.toMatchObject({
        extensions: { code: "BAD_USER_INPUT", field: "roleId" },
      });
    });

    it("throws NotFoundException for an unknown role", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(null);
      await expect(resolver.relinkRole(buildUser(true), ROLE, CLUB)).rejects.toThrow(
        NotFoundException
      );
    });
  });

  describe("deleteRole (mutation)", () => {
    it("throws NotFoundException when role not found", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(null);
      await expect(resolver.deleteRole(buildUser(true), "missing")).rejects.toThrow(
        NotFoundException
      );
    });

    it("destroys role and commits on success", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(fakeRole);
      (fakeRole.destroy as jest.Mock).mockResolvedValue(undefined);
      const result = await resolver.deleteRole(buildUser(true), "role-uuid");
      expect(fakeRole.destroy).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(true);
    });
  });

  describe("createRole (mutation)", () => {
    it("creates role and commits on success", async () => {
      jest.spyOn(Role, "create").mockResolvedValue(fakeRole);
      (fakeRole.setClaims as jest.Mock).mockResolvedValue(undefined);
      const result = await resolver.createRole(buildUser(true), {
        linkId: "club-uuid",
        linkType: "club",
        claims: [{ id: "c1" }],
      } as any);
      expect(Role.create).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(fakeRole);
    });
  });

  describe("addPlayerToRole (mutation)", () => {
    it("throws NotFoundException when role not found", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(null);
      await expect(resolver.addPlayerToRole(buildUser(true), "missing", "p1")).rejects.toThrow(
        NotFoundException
      );
    });

    it("throws NotFoundException when player not found", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(fakeRole);
      jest.spyOn(Player, "findByPk").mockResolvedValue(null);
      await expect(resolver.addPlayerToRole(buildUser(true), "role-uuid", "p1")).rejects.toThrow(
        NotFoundException
      );
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("adds player to role and commits on success", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(fakeRole);
      const fakePlayer = {} as unknown as Player;
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer);
      (fakeRole.addPlayer as jest.Mock).mockResolvedValue(undefined);
      const result = await resolver.addPlayerToRole(buildUser(true), "role-uuid", "p1");
      expect(fakeRole.addPlayer).toHaveBeenCalledWith(fakePlayer, { transaction: mockTransaction });
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(true);
    });
  });

  describe("removePlayerFromRole (mutation)", () => {
    it("throws NotFoundException when role not found", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(null);
      await expect(resolver.removePlayerFromRole(buildUser(true), "missing", "p1")).rejects.toThrow(
        NotFoundException
      );
    });

    it("removes player and commits on success", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(fakeRole);
      const fakePlayer = {} as unknown as Player;
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer);
      (fakeRole.removePlayer as jest.Mock).mockResolvedValue(undefined);
      const result = await resolver.removePlayerFromRole(buildUser(true), "role-uuid", "p1");
      expect(fakeRole.removePlayer).toHaveBeenCalledWith(fakePlayer, {
        transaction: mockTransaction,
      });
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(true);
    });
  });

  describe("audit entries (BAD-473)", () => {
    const user = buildUser(true);
    const role = () =>
      ({
        id: "role-uuid",
        name: "Admins",
        description: "Club admins",
        locked: false,
        linkId: "club-uuid",
        linkType: "club",
        update: jest.fn(async function (this: Role, changes: Partial<Role>) {
          Object.assign(this, changes);
          return this;
        }),
        setClaims: jest.fn(),
        getClaims: jest.fn().mockResolvedValue([{ id: "c-old" }]),
        getPlayers: jest.fn().mockResolvedValue([{ id: "m-1" }]),
        hasPlayer: jest.fn().mockResolvedValue(false),
        players: [{ id: "m-1" }],
        destroy: jest.fn(),
        addPlayer: jest.fn(),
        addPlayers: jest.fn(),
        removePlayer: jest.fn(),
      }) as unknown as Role;

    it("records a role change with its claims before and after, before committing", async () => {
      const dbRole = role();
      jest.spyOn(Role, "findByPk").mockResolvedValue(dbRole);
      mockTransaction.commit.mockImplementation(() => {
        expect(audit).toHaveBeenCalled();
      });

      await resolver.updateRole(user, {
        id: "role-uuid",
        name: "Board",
        claims: [{ id: "c-new" }],
      } as any);

      expect(audit).toHaveBeenCalledWith(
        {
          action: LoggingAction.RoleChanged,
          actorId: "user-uuid",
          entity: "Role",
          id: "role-uuid",
          before: expect.objectContaining({ name: "Admins", claimIds: ["c-old"] }),
          after: expect.objectContaining({ name: "Board", claimIds: ["c-new"] }),
        },
        mockTransaction
      );
      expect(mockTransaction.commit).toHaveBeenCalled();
    });

    it("leaves the claims out when they do not change", async () => {
      const dbRole = role();
      jest.spyOn(Role, "findByPk").mockResolvedValue(dbRole);

      await resolver.updateRole(user, { id: "role-uuid", name: "Board" } as any);

      const [{ before, after }] = audit.mock.calls[0];
      expect(before).not.toHaveProperty("claimIds");
      expect(after).not.toHaveProperty("claimIds");
      expect(dbRole.getClaims).not.toHaveBeenCalled();
    });

    it("records nothing when the change fails", async () => {
      const dbRole = role();
      (dbRole.update as jest.Mock).mockRejectedValue(new Error("db fail"));
      jest.spyOn(Role, "findByPk").mockResolvedValue(dbRole);

      await expect(resolver.updateRole(user, { id: "role-uuid" } as any)).rejects.toThrow();

      expect(audit).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("rolls the change back when the entry cannot be written", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(role());
      audit.mockRejectedValue(new Error("log fail"));

      await expect(resolver.updateRole(user, { id: "role-uuid" } as any)).rejects.toThrow(
        "log fail"
      );

      expect(mockTransaction.commit).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("records a new role", async () => {
      const dbRole = role();
      jest.spyOn(Role, "create").mockResolvedValue(dbRole);

      await resolver.createRole(user, {
        name: "Admins",
        linkId: "club-uuid",
        linkType: "club",
        claims: [{ id: "c1" }],
      } as any);

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: LoggingAction.RoleChanged,
          id: "role-uuid",
          before: null,
          after: expect.objectContaining({ name: "Admins", claimIds: ["c1"] }),
        }),
        mockTransaction
      );
    });

    it("records a relink", async () => {
      const ROLE = "11111111-2222-4333-8444-555555555555";
      const CLUB = "22222222-3333-4444-8555-666666666666";
      const dbRole = role();
      jest.spyOn(Role, "findByPk").mockResolvedValue(dbRole);
      jest.spyOn(Club, "findByPk").mockResolvedValue({ id: CLUB } as Club);

      await resolver.relinkRole(user, ROLE, CLUB);

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: LoggingAction.RoleChanged,
          actorId: "user-uuid",
          before: { linkId: "club-uuid" },
          after: { linkId: CLUB },
        }),
        mockTransaction
      );
    });

    it("records a deleted role", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(role());

      await resolver.deleteRole(user, "role-uuid");

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: LoggingAction.RoleDeleted,
          entity: "Role",
          id: "role-uuid",
          before: expect.objectContaining({
            name: "Admins",
            linkId: "club-uuid",
            claimIds: ["c-old"],
            memberIds: ["m-1"],
          }),
        }),
        mockTransaction
      );
    });

    it("records an added member", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(role());
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await resolver.addPlayerToRole(user, "role-uuid", "p1");

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: LoggingAction.RoleMembersChanged,
          id: "role-uuid",
          after: { added: ["p1"] },
        }),
        mockTransaction
      );
    });

    it("records the members added in bulk", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(role());
      jest
        .spyOn(Player, "findAll")
        .mockResolvedValue([{ id: "m-1" }, { id: "p2" }] as unknown as Player[]);

      await resolver.updateRolePlayers(user, "role-uuid", ["m-1", "p2"]);

      // m-1 was a member already: only p2 is added.
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: LoggingAction.RoleMembersChanged,
          after: { added: ["p2"] },
        }),
        mockTransaction
      );
    });

    it("records nothing when the player is a member already", async () => {
      const dbRole = role();
      (dbRole.hasPlayer as jest.Mock).mockResolvedValue(true);
      jest.spyOn(Role, "findByPk").mockResolvedValue(dbRole);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await resolver.addPlayerToRole(user, "role-uuid", "p1");

      expect(audit).not.toHaveBeenCalled();
    });

    it("records nothing when the player was not a member", async () => {
      jest.spyOn(Role, "findByPk").mockResolvedValue(role());
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await resolver.removePlayerFromRole(user, "role-uuid", "p1");

      expect(audit).not.toHaveBeenCalled();
    });

    it("records a removed member", async () => {
      const dbRole = role();
      (dbRole.hasPlayer as jest.Mock).mockResolvedValue(true);
      jest.spyOn(Role, "findByPk").mockResolvedValue(dbRole);
      jest.spyOn(Player, "findByPk").mockResolvedValue({ id: "p1" } as Player);

      await resolver.removePlayerFromRole(user, "role-uuid", "p1");

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          action: LoggingAction.RoleMembersChanged,
          after: { removed: ["p1"] },
        }),
        mockTransaction
      );
    });
  });
});

/**
 * Who manages a role (BAD-474, the grants of before the declared policies):
 * edit-any:club, or edit:role through the role of the entity the role is
 * linked to (club, team or competition); updateRolePlayers also accepts
 * edit:<linkType> of that entity. A new role counts its link only when the
 * link names an existing entity of its type.
 */
describe("RoleResolver authorization (declared policies)", () => {
  const CLUB = "11111111-1111-4111-8111-111111111111";
  const ROLE = "22222222-2222-4222-8222-222222222222";
  const TEAM = "33333333-3333-4333-8333-333333333333";
  const EVENT = "44444444-4444-4444-8444-444444444444";
  const OTHER_EVENT = "55555555-5555-4555-8555-555555555555";

  const MUTATIONS = [
    ["updateRole", { data: { id: ROLE } }],
    ["deleteRole", { id: ROLE }],
    ["addPlayerToRole", { roleId: ROLE, playerId: "p" }],
    ["removePlayerFromRole", { roleId: ROLE, playerId: "p" }],
    ["updateRolePlayers", { roleId: ROLE, playerIds: [] }],
    ["createRole", {}],
  ] as const;

  /** A stored role linked to `linkId`, and for createRole a new one with the same link. */
  const linkedTo = (linkType: string, linkId: string) => {
    jest.spyOn(Role, "findByPk").mockResolvedValue({ id: ROLE, linkType, linkId } as never);
    const target = (type: string) => (id: unknown) =>
      Promise.resolve(type === linkType && id === linkId ? ({ id } as never) : null);
    jest.spyOn(Club, "findByPk").mockImplementation(target("club"));
    jest.spyOn(Team, "findByPk").mockImplementation(target("team"));
    jest.spyOn(EventCompetition, "findByPk").mockImplementation(target("competition"));
    jest.spyOn(EventTournament, "findByPk").mockImplementation(target("tournament"));
  };
  afterEach(() => jest.restoreAllMocks());

  const outcome = (
    method: (typeof MUTATIONS)[number][0],
    args: object,
    link: { linkType: string; linkId: string },
    permissions?: string[]
  ) =>
    authorizationOutcome(RoleResolver, method, {
      args: method === "createRole" ? { data: link } : args,
      user: permissions ? testPlayer(permissions) : undefined,
    });

  it.each(MUTATIONS)("%s: club role", async (method, args) => {
    linkedTo("club", CLUB);
    const call = (permissions?: string[]) =>
      outcome(method, args, { linkType: "club", linkId: CLUB }, permissions);
    await expect(call()).resolves.toBe("UNAUTHENTICATED");
    await expect(call([])).resolves.toBe("PERMISSION_DENIED");
    await expect(call(["edit:role", "other_edit:role", "edit:claims"])).resolves.toBe(
      "PERMISSION_DENIED"
    );
    await expect(call([`${CLUB}_edit:role`])).resolves.toBe("allowed");
    await expect(call(["edit-any:club"])).resolves.toBe("allowed");
    await expect(call([`${CLUB}_edit:club`])).resolves.toBe(
      method === "updateRolePlayers" ? "allowed" : "PERMISSION_DENIED"
    );
  });

  it.each(MUTATIONS)("%s: team role", async (method, args) => {
    linkedTo("team", TEAM);
    const call = (permissions: string[]) =>
      outcome(method, args, { linkType: "team", linkId: TEAM }, permissions);
    await expect(call([`${TEAM}_edit:role`])).resolves.toBe("allowed");
    await expect(call([`${CLUB}_edit:role`, "other_edit:role"])).resolves.toBe("PERMISSION_DENIED");
    await expect(call([`${TEAM}_edit:team`])).resolves.toBe(
      method === "updateRolePlayers" ? "allowed" : "PERMISSION_DENIED"
    );
    await expect(call(["edit-any:club"])).resolves.toBe("allowed");
  });

  it.each(MUTATIONS)("%s: competition role", async (method, args) => {
    linkedTo("competition", EVENT);
    const call = (permissions: string[]) =>
      outcome(method, args, { linkType: "competition", linkId: EVENT }, permissions);
    await expect(call([`${EVENT}_edit:role`])).resolves.toBe("allowed");
    await expect(call([`${OTHER_EVENT}_edit:role`, "edit:competition"])).resolves.toBe(
      "PERMISSION_DENIED"
    );
    await expect(call([`${EVENT}_edit:competition`])).resolves.toBe(
      method === "updateRolePlayers" ? "allowed" : "PERMISSION_DENIED"
    );
    await expect(call(["edit-any:club"])).resolves.toBe("allowed");
  });

  it("createRole: a club admin may not link a team or competition role to its club id", async () => {
    linkedTo("club", CLUB);
    for (const linkType of ["team", "competition", "tournament", "global"]) {
      await expect(
        authorizationOutcome(RoleResolver, "createRole", {
          args: { data: { linkType, linkId: CLUB } },
          user: testPlayer([`${CLUB}_edit:role`, `${CLUB}_edit:club`]),
        })
      ).resolves.toBe("PERMISSION_DENIED");
    }
  });

  it("createRole: a link that does not exist counts for edit-any:club only", async () => {
    linkedTo("club", CLUB);
    const call = (permissions: string[]) =>
      authorizationOutcome(RoleResolver, "createRole", {
        args: { data: { linkType: "competition", linkId: OTHER_EVENT } },
        user: testPlayer(permissions),
      });
    await expect(call([`${OTHER_EVENT}_edit:role`])).resolves.toBe("PERMISSION_DENIED");
    await expect(call(["edit-any:club"])).resolves.toBe("allowed");
  });
});
