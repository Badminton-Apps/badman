import { Test, TestingModule } from "@nestjs/testing";
import { expectRequiresAny } from "@badman/backend-authorization";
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
      const response = await resolver.clubPlayerMemberships({} as any);
      expect(response).toBe(result);
    });
  });
});

describe("ClubPlayerMembershipsResolver authorization (declared policies)", () => {
  it("clubPlayerMemberships needs change:transfer", async () => {
    await expectRequiresAny(
      ClubPlayerMembershipsResolver,
      "clubPlayerMemberships",
      ["change:transfer"],
      {
        refused: ["edit-any:club"],
      }
    );
  });
});
