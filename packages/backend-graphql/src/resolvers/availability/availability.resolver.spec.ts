import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Test, TestingModule } from "@nestjs/testing";
import { NotFoundException } from "@nestjs/common";
import { Sequelize } from "sequelize-typescript";
import { Availability, Location } from "@badman/backend-database";
import { AvailabilitysResolver } from "./availability.resolver";

describe("AvailabilitysResolver", () => {
  let resolver: AvailabilitysResolver;
  let mockTransaction: { commit: jest.Mock; rollback: jest.Mock };

  beforeEach(async () => {
    mockTransaction = { commit: jest.fn(), rollback: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AvailabilitysResolver,
        {
          provide: Sequelize,
          useValue: { transaction: jest.fn().mockResolvedValue(mockTransaction) },
        },
      ],
    }).compile();

    resolver = module.get<AvailabilitysResolver>(AvailabilitysResolver);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("availability (query)", () => {
    it("returns availability by id", async () => {
      const a = { id: "a-uuid" } as unknown as Availability;
      jest.spyOn(Availability, "findByPk").mockResolvedValue(a);
      expect(await resolver.availability("a-uuid")).toBe(a);
    });

    it("returns null when availability not found", async () => {
      jest.spyOn(Availability, "findByPk").mockResolvedValue(null);
      expect(await resolver.availability("missing")).toBeNull();
    });
  });

  describe("availabilities (query)", () => {
    it("returns paged availability results", async () => {
      const result = { count: 1, rows: [{ id: "a-uuid" }] } as any;
      jest.spyOn(Availability, "findAndCountAll").mockResolvedValue(result);
      expect(await resolver.availabilities({} as any)).toBe(result);
    });
  });

  describe("createAvailability (mutation)", () => {
    it("throws NotFoundException when location not found", async () => {
      jest.spyOn(Location, "findByPk").mockResolvedValue(null);
      await expect(resolver.createAvailability({ locationId: "loc-uuid" } as any)).rejects.toThrow(
        NotFoundException
      );
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("creates availability and commits on success", async () => {
      const fakeLocation = { clubId: "club-uuid" } as unknown as Location;
      const fakeAvail = { id: "a-new" } as unknown as Availability;
      jest.spyOn(Location, "findByPk").mockResolvedValue(fakeLocation);
      jest.spyOn(Availability, "create").mockResolvedValue(fakeAvail);
      const result = await resolver.createAvailability({ locationId: "loc-uuid" } as any);
      expect(Availability.create).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(fakeAvail);
    });
  });

  describe("updateAvailability (mutation)", () => {
    it("throws NotFoundException when availability not found", async () => {
      jest.spyOn(Availability, "findByPk").mockResolvedValue(null);
      await expect(resolver.updateAvailability({ id: "missing" } as any)).rejects.toThrow(
        NotFoundException
      );
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });

    it("updates availability and commits on success", async () => {
      const fakeAvail = {
        location: { clubId: "club-uuid" },
        toJSON: jest.fn().mockReturnValue({ id: "a-uuid" }),
        update: jest.fn().mockResolvedValue(undefined),
      } as unknown as Availability;
      jest.spyOn(Availability, "findByPk").mockResolvedValue(fakeAvail);
      const result = await resolver.updateAvailability({ id: "a-uuid", exceptions: [] } as any);
      expect(fakeAvail.update).toHaveBeenCalled();
      expect(mockTransaction.commit).toHaveBeenCalled();
      expect(result).toBe(fakeAvail);
    });

    describe("location (BAD-469)", () => {
      const OTHER_LOCATION = "11111111-2222-4333-8444-555555555555";
      const storedAvailability = () =>
        ({
          locationId: "loc-uuid",
          location: { clubId: "club-uuid" },
          toJSON: jest.fn().mockReturnValue({}),
          update: jest.fn().mockResolvedValue(undefined),
        }) as unknown as Availability;

      it("refuses a location of another club", async () => {
        const fakeAvail = storedAvailability();
        jest.spyOn(Availability, "findByPk").mockResolvedValue(fakeAvail);
        jest
          .spyOn(Location, "findByPk")
          .mockResolvedValue({ id: OTHER_LOCATION, clubId: "other-club" } as Location);

        await expect(
          resolver.updateAvailability({
            id: "a-uuid",
            locationId: OTHER_LOCATION,
            exceptions: [],
          } as never)
        ).rejects.toMatchObject({ extensions: { code: "BAD_USER_INPUT", field: "locationId" } });
        expect(fakeAvail.update).not.toHaveBeenCalled();
        expect(mockTransaction.rollback).toHaveBeenCalled();
      });

      it("accepts another location of the same club", async () => {
        const fakeAvail = storedAvailability();
        jest.spyOn(Availability, "findByPk").mockResolvedValue(fakeAvail);
        jest
          .spyOn(Location, "findByPk")
          .mockResolvedValue({ id: OTHER_LOCATION, clubId: "club-uuid" } as Location);

        await resolver.updateAvailability({
          id: "a-uuid",
          locationId: OTHER_LOCATION,
          exceptions: [],
        } as never);
        expect(fakeAvail.update).toHaveBeenCalled();
      });

      it("does not look up the stored location sent back unchanged", async () => {
        const fakeAvail = storedAvailability();
        jest.spyOn(Availability, "findByPk").mockResolvedValue(fakeAvail);
        const findLocation = jest.spyOn(Location, "findByPk");

        await resolver.updateAvailability({
          id: "a-uuid",
          locationId: "loc-uuid",
          exceptions: [],
        } as never);
        expect(findLocation).not.toHaveBeenCalled();
        expect(mockTransaction.commit).toHaveBeenCalled();
      });
    });

    it("rolls back on error", async () => {
      const fakeAvail = {
        location: { clubId: "club-uuid" },
        toJSON: jest.fn().mockReturnValue({}),
        update: jest.fn().mockRejectedValue(new Error("db fail")),
      } as unknown as Availability;
      jest.spyOn(Availability, "findByPk").mockResolvedValue(fakeAvail);
      await expect(
        resolver.updateAvailability({ id: "a-uuid", exceptions: [] } as any)
      ).rejects.toThrow("db fail");
      expect(mockTransaction.rollback).toHaveBeenCalled();
    });
  });
});

describe("AvailabilitysResolver authorization (declared policies)", () => {
  const CLUB = "11111111-1111-4111-8111-111111111111";
  const LOCATION = "22222222-2222-4222-8222-222222222222";
  const AVAILABILITY = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    jest.spyOn(Location, "findByPk").mockResolvedValue({ id: LOCATION, clubId: CLUB } as never);
    jest
      .spyOn(Availability, "findByPk")
      .mockResolvedValue({ id: AVAILABILITY, locationId: LOCATION } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ["createAvailability", { data: { locationId: LOCATION } }],
    ["updateAvailability", { data: { id: AVAILABILITY } }],
  ] as const)(
    "%s needs edit:location of the location's club, or edit-any:club",
    async (method, args) => {
      const call = (user?: unknown) =>
        authorizationOutcome(AvailabilitysResolver, method, { user, args });
      await expect(call()).resolves.toBe("UNAUTHENTICATED");
      await expect(call(testPlayer(["other_edit:location", "edit:location"]))).resolves.toBe(
        "PERMISSION_DENIED"
      );
      await expect(call(testPlayer([`${CLUB}_edit:location`]))).resolves.toBe("allowed");
      await expect(call(testPlayer(["edit-any:club"]))).resolves.toBe("allowed");
    }
  );
});
