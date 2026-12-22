import { Test, TestingModule } from "@nestjs/testing";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { ClubPlayerMembership, Player } from "@badman/backend-database";
import { ClubPlayerMembershipsResolver } from "./club-membership.resolver";

describe("ClubPlayerMembershipsResolver", () => {
  let resolver: ClubPlayerMembershipsResolver;

  const buildUser = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [ClubPlayerMembershipsResolver],
    }).compile();

    resolver = module.get<ClubPlayerMembershipsResolver>(ClubPlayerMembershipsResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("clubPlayerMemberships (query)", () => {
    it("returns paged memberships when user has change:transfer permission", async () => {
      const result = {
        count: 2,
        rows: [{ id: "m1" }, { id: "m2" }],
      } as unknown as { count: number; rows: ClubPlayerMembership[] };
      jest.spyOn(ClubPlayerMembership, "findAndCountAll").mockResolvedValue(result as any);
      const response = await resolver.clubPlayerMemberships(buildUser(true), {} as any);
      expect(response).toBe(result);
    });
  });
});

describe("ClubPlayerMembershipsResolver authorization (declared policies)", () => {
  it("clubPlayerMemberships needs change:transfer", async () => {
    const call = (user?: unknown) =>
      authorizationOutcome(ClubPlayerMembershipsResolver, "clubPlayerMemberships", { user });
    await expect(call()).resolves.toBe("UNAUTHENTICATED");
    await expect(call(testPlayer(["edit-any:club"]))).resolves.toBe("PERMISSION_DENIED");
    await expect(call(testPlayer(["change:transfer"]))).resolves.toBe("allowed");
  });
});
