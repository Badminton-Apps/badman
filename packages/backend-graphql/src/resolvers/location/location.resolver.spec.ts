import { Test, TestingModule } from "@nestjs/testing";
import { Logger } from "@nestjs/common";
import { GraphQLError } from "graphql";
import { Sequelize } from "sequelize-typescript";
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Club, Location, LocationNewInput, Player } from "@badman/backend-database";
import { ErrorCode } from "../../utils";
import { LocationResolver } from "./location.resolver";

describe("LocationResolver.createLocation", () => {
  let resolver: LocationResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  const userWithPermission = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  const baseInput = (overrides: Partial<LocationNewInput> = {}): LocationNewInput =>
    ({
      clubId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      name: "Sports Hall",
      ...overrides,
    }) as LocationNewInput;

  beforeEach(async () => {
    mockTransaction = {
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LocationResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
      ],
    }).compile();

    resolver = module.get<LocationResolver>(LocationResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  // ---------------------------------------------------------------------------
  // BAD_USER_INPUT — UUID validation (T014)
  // ---------------------------------------------------------------------------

  it("throws BAD_USER_INPUT and logs warn when newLocationData.clubId is not a UUID", async () => {
    const user = userWithPermission(true);
    const txSpy = jest.spyOn(resolver["_sequelize"], "transaction");
    const warnSpy = jest.spyOn(Logger.prototype, "warn");

    try {
      await resolver.createLocation(baseInput({ clubId: "smash-for-fun" }), user);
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
      expect.objectContaining({
        code: ErrorCode.BAD_USER_INPUT,
        field: "clubId",
        value: "smash-for-fun",
      })
    );
  });

  // ---------------------------------------------------------------------------
  // Existing behavior — club not found
  // ---------------------------------------------------------------------------

  it("throws NotFoundException when club does not exist (UUID path unchanged)", async () => {
    const user = userWithPermission(true);
    jest.spyOn(Club, "findByPk").mockResolvedValue(null);

    await expect(resolver.createLocation(baseInput(), user)).rejects.toThrow();

    expect(mockTransaction.rollback).toHaveBeenCalled();
    expect(mockTransaction.commit).not.toHaveBeenCalled();
  });
});

describe("LocationResolver.updateLocation (BAD-469)", () => {
  const LOCATION = "11111111-2222-4333-8444-555555555555";
  const CLUB = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
  let resolver: LocationResolver;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LocationResolver,
        {
          provide: Sequelize,
          useValue: {
            transaction: jest.fn().mockResolvedValue({ commit: jest.fn(), rollback: jest.fn() }),
          },
        },
      ],
    }).compile();
    resolver = module.get<LocationResolver>(LocationResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  it("allows an admin of the stored club or a global club admin", async () => {
    jest
      .spyOn(Location, "findByPk")
      .mockResolvedValue({ id: LOCATION, clubId: CLUB } as unknown as Location);
    // The clubId in the input does not decide: the stored club does.
    const args = { data: { id: LOCATION, clubId: "other-club" } };
    const outcome = (perms: string[]) =>
      authorizationOutcome(LocationResolver, "updateLocation", { args, user: testPlayer(perms) });

    await expect(outcome(["other-club_edit:location"])).resolves.toBe("PERMISSION_DENIED");
    await expect(outcome([`${CLUB}_edit:location`])).resolves.toBe("allowed");
    await expect(outcome(["edit-any:club"])).resolves.toBe("allowed");
  });

  it("updates the location and keeps its club", async () => {
    const update = jest.fn().mockResolvedValue(undefined);
    jest.spyOn(Location, "findByPk").mockResolvedValue({
      id: LOCATION,
      clubId: CLUB,
      toJSON: () => ({ id: LOCATION, clubId: CLUB, name: "Old" }),
      update,
    } as unknown as Location);

    await resolver.updateLocation({
      id: LOCATION,
      name: "Hall",
      coordinates: { latitude: 51, longitude: 4 },
    });

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        clubId: CLUB,
        name: "Hall",
        coordinates: { type: "Point", coordinates: [4, 51] },
      }),
      expect.anything()
    );
  });
});

describe("LocationResolver authorization (declared policies)", () => {
  const LOCATION = "11111111-2222-4333-8444-555555555555";
  const CLUB = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

  beforeEach(() => {
    jest
      .spyOn(Location, "findByPk")
      .mockResolvedValue({ id: LOCATION, clubId: CLUB } as unknown as Location);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["createLocation", { data: { clubId: CLUB } }],
    ["removeLocation", { id: LOCATION }],
  ] as const)("%s needs edit:location of the club, or edit-any:club", async (method, args) => {
    const call = (user?: unknown) => authorizationOutcome(LocationResolver, method, { user, args });
    await expect(call()).resolves.toBe("UNAUTHENTICATED");
    await expect(call(testPlayer(["other-club_edit:location", "edit:location"]))).resolves.toBe(
      "PERMISSION_DENIED"
    );
    await expect(call(testPlayer([`${CLUB}_edit:location`]))).resolves.toBe("allowed");
    await expect(call(testPlayer(["edit-any:club"]))).resolves.toBe("allowed");
  });
});
