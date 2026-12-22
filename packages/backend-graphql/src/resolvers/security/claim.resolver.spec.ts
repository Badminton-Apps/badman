import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Test, TestingModule } from "@nestjs/testing";
import { NotFoundException } from "@nestjs/common";
import { Sequelize } from "sequelize-typescript";
import { Claim, Player } from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { AuditService } from "@badman/backend-database";
import { ClaimResolver } from "./claim.resolver";

describe("ClaimResolver", () => {
  let resolver: ClaimResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };
  let audit: jest.SpyInstance;

  const buildUser = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClaimResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
      ],
    }).compile();

    resolver = module.get<ClaimResolver>(ClaimResolver);
    audit = jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("claim (query)", () => {
    it("returns claim by id", async () => {
      const fakeClaim = { id: "c-uuid" } as unknown as Claim;
      jest.spyOn(Claim, "findByPk").mockResolvedValue(fakeClaim);
      expect(await resolver.claim("c-uuid")).toBe(fakeClaim);
    });

    it("throws NotFoundException when claim not found", async () => {
      jest.spyOn(Claim, "findByPk").mockResolvedValue(null);
      await expect(resolver.claim("missing")).rejects.toThrow(NotFoundException);
    });
  });

  describe("claims (query)", () => {
    it("returns list of claims", async () => {
      const list = [{ id: "c1" }, { id: "c2" }] as unknown as Claim[];
      jest.spyOn(Claim, "findAll").mockResolvedValue(list);
      expect(await resolver.claims({} as any)).toEqual(list);
    });

    it("returns empty array when no claims exist", async () => {
      jest.spyOn(Claim, "findAll").mockResolvedValue([]);
      expect(await resolver.claims({} as any)).toEqual([]);
    });
  });

  describe("assignClaim (mutation)", () => {
    it("throws NotFoundException when player not found", async () => {
      jest.spyOn(Player, "findByPk").mockResolvedValue(null);
      await expect(resolver.assignClaim(buildUser(true), "c-uuid", "p-uuid", true)).rejects.toThrow(
        NotFoundException
      );
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("adds claim and commits on success", async () => {
      const fakePlayer = {
        hasClaim: jest.fn().mockResolvedValue(false),
        addClaim: jest.fn().mockResolvedValue(undefined),
      } as unknown as Player;
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer);
      const result = await resolver.assignClaim(buildUser(true), "c-uuid", "p-uuid", true);
      expect(fakePlayer.addClaim).toHaveBeenCalledWith("c-uuid", { transaction: mockTransaction });
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(true);
    });

    it("removes claim when active=false", async () => {
      const fakePlayer = {
        hasClaim: jest.fn().mockResolvedValue(false),
        removeClaim: jest.fn().mockResolvedValue(undefined),
      } as unknown as Player;
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer);
      await resolver.assignClaim(buildUser(true), "c-uuid", "p-uuid", false);
      expect(fakePlayer.removeClaim).toHaveBeenCalledWith("c-uuid", {
        transaction: mockTransaction,
      });
    });

    it("rolls back on error", async () => {
      const fakePlayer = {
        hasClaim: jest.fn().mockResolvedValue(false),
        addClaim: jest.fn().mockRejectedValue(new Error("db fail")),
      } as unknown as Player;
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer);
      await expect(resolver.assignClaim(buildUser(true), "c-uuid", "p-uuid", true)).rejects.toThrow(
        "db fail"
      );
      expect(mockTransaction.rollback).toHaveBeenCalled();
      expect(mockTransaction.commit).not.toHaveBeenCalled();
    });
  });

  describe("assignClaims (mutation)", () => {
    it("throws NotFoundException when a player in the list is not found", async () => {
      jest.spyOn(Player, "findByPk").mockResolvedValue(null);
      await expect(
        resolver.assignClaims(buildUser(true), [
          { playerId: "p-uuid", claimId: "c-uuid", active: true },
        ])
      ).rejects.toThrow(NotFoundException);
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("processes all claims and commits on success", async () => {
      const fakePlayer = {
        hasClaim: jest.fn().mockResolvedValue(false),
        addClaim: jest.fn().mockResolvedValue(undefined),
        removeClaim: jest.fn().mockResolvedValue(undefined),
      } as unknown as Player;
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer);
      const result = await resolver.assignClaims(buildUser(true), [
        { playerId: "p1", claimId: "c1", active: true },
        { playerId: "p2", claimId: "c2", active: false },
      ]);
      expect(result).toBe(true);
      expect(mockTransaction.commit).toHaveBeenCalled();
    });

    it("rolls back on error during processing", async () => {
      const fakePlayer = {
        hasClaim: jest.fn().mockResolvedValue(false),
        addClaim: jest.fn().mockRejectedValue(new Error("bulk fail")),
      } as unknown as Player;
      jest.spyOn(Player, "findByPk").mockResolvedValue(fakePlayer);
      await expect(
        resolver.assignClaims(buildUser(true), [{ playerId: "p1", claimId: "c1", active: true }])
      ).rejects.toThrow("bulk fail");
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });

  describe("audit entries (BAD-473)", () => {
    const player = (id: string) =>
      ({
        id,
        hasClaim: jest.fn().mockResolvedValue(false),
        addClaim: jest.fn(),
        removeClaim: jest.fn(),
      }) as unknown as Player;

    it("records a granted claim with what the player had before", async () => {
      const target = player("p1");
      jest.spyOn(Player, "findByPk").mockResolvedValue(target);

      await resolver.assignClaim(buildUser(true), "c1", "p1", true);

      expect(audit).toHaveBeenCalledWith(
        {
          action: LoggingAction.ClaimChanged,
          actorId: "user-uuid",
          entity: "Player",
          id: "p1",
          before: { claimId: "c1", active: false },
          after: { claimId: "c1", active: true },
        },
        mockTransaction
      );
    });

    it("records a revoked claim", async () => {
      const target = player("p1");
      (target.hasClaim as jest.Mock).mockResolvedValue(true);
      jest.spyOn(Player, "findByPk").mockResolvedValue(target);

      await resolver.assignClaim(buildUser(true), "c1", "p1", false);

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          before: { claimId: "c1", active: true },
          after: { claimId: "c1", active: false },
        }),
        mockTransaction
      );
    });

    it("records each claim of a batch, before committing", async () => {
      jest.spyOn(Player, "findByPk").mockImplementation(async (id) => player(String(id)));
      mockTransaction.commit.mockImplementation(() => {
        expect(audit).toHaveBeenCalledTimes(2);
      });

      await resolver.assignClaims(buildUser(true), [
        { playerId: "p1", claimId: "c1", active: true },
        { playerId: "p2", claimId: "c2", active: false },
      ]);

      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({ id: "p1", after: { claimId: "c1", active: true } }),
        mockTransaction
      );
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({ id: "p2", after: { claimId: "c2", active: false } }),
        mockTransaction
      );
      expect(mockTransaction.commit).toHaveBeenCalled();
    });

    it("rolls the claim change back when the entry cannot be written", async () => {
      jest.spyOn(Player, "findByPk").mockResolvedValue(player("p1"));
      audit.mockRejectedValue(new Error("log fail"));

      await expect(resolver.assignClaim(buildUser(true), "c1", "p1", true)).rejects.toThrow(
        "log fail"
      );
      expect(mockTransaction.commit).not.toHaveBeenCalled();
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });
});

describe("ClaimResolver authorization (declared policies)", () => {
  it.each([
    ["assignClaim", ["edit:claims"]],
    ["assignClaims", ["edit:claims"]],
  ] as const)("%s needs one of %j", async (method, permissions) => {
    await expect(authorizationOutcome(ClaimResolver, method, {})).resolves.toBe("UNAUTHENTICATED");
    await expect(
      authorizationOutcome(ClaimResolver, method, { user: testPlayer([]) })
    ).resolves.toBe("PERMISSION_DENIED");
    for (const permission of permissions) {
      await expect(
        authorizationOutcome(ClaimResolver, method, { user: testPlayer([permission]) })
      ).resolves.toBe("allowed");
    }
  });
});
