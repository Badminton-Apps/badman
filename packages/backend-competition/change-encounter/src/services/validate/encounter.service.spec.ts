import {
  DatabaseModule,
  DrawCompetition,
  DrawCompetitionBuilder,
  EncounterCompetition,
  EncounterCompetitionBuilder,
  EventCompetition,
  EventCompetitionBuilder,
  Location,
  Rule,
  SubEventCompetition,
  SubEventCompetitionBuilder,
} from "@badman/backend-database";
import { NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { LevelType, SubEventTypeEnum } from "@badman/utils";
import { EncounterValidationService } from "./encounter.service";

describe("EncounterValidationService", () => {
  let service: EncounterValidationService;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  let draw: DrawCompetition;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  let event: EventCompetition;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  let subEvent: SubEventCompetition;
  let encounter: EncounterCompetition;
  let module: TestingModule;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      providers: [EncounterValidationService],
      imports: [
        ConfigModule.forRoot({
          envFilePath: ".env.test",
        }),
        DatabaseModule,
      ],
    }).compile();

    service = module.get<EncounterValidationService>(EncounterValidationService);

    // Setup db
    const sequelize = module.get<Sequelize>(Sequelize);
    await sequelize.sync({ force: true });

    const drawBuilder = DrawCompetitionBuilder.Create().WithName("Test draw");

    const subEventBuilder = SubEventCompetitionBuilder.Create(SubEventTypeEnum.MX, "Test SubEvent")
      .WithIndex(53, 70)
      .WitnMaxLevel(6);

    const encounterBuilder = EncounterCompetitionBuilder.Create();

    event = await EventCompetitionBuilder.Create(LevelType.PROV)
      .WithYear(2020)
      .WithName("Test Event")
      .WithSubEvent(subEventBuilder.WithDraw(drawBuilder.WithEnouncter(encounterBuilder)))
      .Build();

    draw = await drawBuilder.Build();
    subEvent = await subEventBuilder.Build();
    encounter = await encounterBuilder.Build();
  }, 50000);

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  it("refuses an unknown encounter as not found (BAD-477)", async () => {
    await expect(
      service.fetchData({
        teamId: encounter.homeTeamId ?? "",
        encounterId: "00000000-0000-4000-8000-000000000000",
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("loads the event level and sub-event type the competition-week check needs (BAD-465)", async () => {
    const data = await service.fetchData({
      teamId: encounter.homeTeamId ?? "",
      encounterId: encounter.id,
    });

    expect(data.draw.subEventCompetition?.eventType).toBe(SubEventTypeEnum.MX);
    expect(data.draw.subEventCompetition?.eventCompetition?.type).toBe(LevelType.PROV);
  });
});

/**
 * The full-hall check the confirm step runs again inside its transaction,
 * after it locked the hall (BAD-464). It reads the database directly: no
 * validation cache, so a move confirmed a moment earlier counts.
 */
describe("EncounterValidationService.locationCapacityErrors", () => {
  const service = new EncounterValidationService();
  const transaction = { id: "tx" } as never;
  // Saturday 28 November 2026 18:00 in Brussels (winter time, UTC+1)
  const date = new Date("2026-11-28T17:00:00.000Z");
  const hall = {
    id: "location-1",
    name: "Test Sporthal",
    availabilities: [
      {
        season: 2026,
        days: [{ day: "saturday", startTime: "18:00", courts: 4 }],
        exceptions: [],
      },
    ],
  } as unknown as Location;

  beforeEach(() => {
    jest.spyOn(Rule, "findOne").mockResolvedValue({ activated: true } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  const check = () =>
    service.locationCapacityErrors(
      { encounterId: "encounter-1", date, locationId: "location-1", season: 2026 },
      transaction
    );

  it("loads the hall's availability of the season inside the transaction", async () => {
    const findLocations = jest.spyOn(Location, "findAll").mockResolvedValue([hall]);
    const findEncounters = jest
      .spyOn(EncounterCompetition, "findAll")
      .mockResolvedValue([] as never);

    await expect(check()).resolves.toEqual([]);

    expect(findLocations).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "location-1" },
        include: [{ association: "availabilities", where: { season: 2026 } }],
        transaction,
      })
    );
    expect(findEncounters).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
  });

  it("returns the full-hall error when the slot has no room left", async () => {
    jest.spyOn(Location, "findAll").mockResolvedValue([hall]);
    jest
      .spyOn(EncounterCompetition, "findAll")
      .mockResolvedValue(Array(2).fill({ id: "other" }) as never);

    const errors = await check();

    expect(errors.map((e) => e.message)).toEqual([
      "all.competition.change-encounter.errors.location-not-free",
    ]);
  });

  it("checks nothing when the hall rule is switched off in the rules table", async () => {
    jest.spyOn(Rule, "findOne").mockResolvedValue({ activated: false } as never);
    const findLocations = jest.spyOn(Location, "findAll");

    await expect(check()).resolves.toEqual([]);

    expect(Rule.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { group: "change-encounter", name: "LocationRule" },
        transaction,
      })
    );
    expect(findLocations).not.toHaveBeenCalled();
  });

  it("leaves the other hall checks to validate", async () => {
    // No availability for that season: validate already reported it.
    jest.spyOn(Location, "findAll").mockResolvedValue([]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

    await expect(check()).resolves.toEqual([]);
  });
});

describe("EncounterValidationService.hallCapacity (BAD-464)", () => {
  const service = new EncounterValidationService();
  // Saturdays 28 November and 5 December 2026, 18:00 in Brussels (UTC+1)
  const nov28 = new Date("2026-11-28T17:00:00.000Z");
  const dec5 = new Date("2026-12-05T17:00:00.000Z");
  const hall = (days: object[], exceptions: object[] = []) =>
    ({
      id: "location-1",
      name: "Test Sporthal",
      availabilities: [{ season: 2026, days, exceptions }],
    }) as unknown as Location;
  const saturday = { day: "saturday", startTime: "18:00", endTime: "22:00", courts: 4 };
  const encountersAt = (...dates: Date[]) =>
    dates.map((date, i) => ({ id: `e${i}`, date, locationId: "location-1" })) as never;
  const range = { locationIds: ["location-1"], season: 2026, from: nov28, to: dec5 };

  beforeEach(() => {
    jest.spyOn(Rule, "findOne").mockResolvedValue({ activated: true } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it("lists every slot in the range with its capacity, planned encounters and free places", async () => {
    jest.spyOn(Location, "findAll").mockResolvedValue([hall([saturday])]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(encountersAt(nov28));

    const [result] = await service.hallCapacity(range);

    expect(result.locationId).toBe("location-1");
    expect(result.locationName).toBe("Test Sporthal");
    expect(result.slots).toEqual([
      {
        date: nov28,
        startTime: "18:00",
        endTime: "22:00",
        courts: 4,
        capacity: 2,
        planned: 1,
        free: 1,
      },
      {
        date: dec5,
        startTime: "18:00",
        endTime: "22:00",
        courts: 4,
        capacity: 2,
        planned: 0,
        free: 2,
      },
    ]);
  });

  it("reads the halls and the encounters once for the whole range", async () => {
    const findLocations = jest.spyOn(Location, "findAll").mockResolvedValue([hall([saturday])]);
    const findEncounters = jest
      .spyOn(EncounterCompetition, "findAll")
      .mockResolvedValue(encountersAt());

    await service.hallCapacity(range);

    expect(findLocations).toHaveBeenCalledTimes(1);
    expect(findLocations).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ["location-1"] },
        include: [{ association: "availabilities", where: { season: 2026 } }],
      })
    );
    expect(findEncounters).toHaveBeenCalledTimes(1);
  });

  it("uses Brussels summer time for a date in October", async () => {
    jest.spyOn(Location, "findAll").mockResolvedValue([hall([saturday])]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(encountersAt());
    const oct3 = new Date("2026-10-03T16:00:00.000Z"); // 18:00 Brussels (UTC+2)

    const [result] = await service.hallCapacity({
      ...range,
      from: new Date("2026-10-02T22:00:00.000Z"),
      to: new Date("2026-10-04T21:59:59.000Z"),
    });

    expect(result.slots.map((s) => s.date)).toEqual([oct3]);
  });

  it("leaves out a date on which the hall is closed, as the full-hall check does", async () => {
    jest
      .spyOn(Location, "findAll")
      .mockResolvedValue([hall([saturday], [{ start: nov28, end: nov28 }])]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(encountersAt());

    const [result] = await service.hallCapacity(range);

    expect(result.slots.map((s) => s.date)).toEqual([dec5]);
  });

  it("gives no capacity for a slot without a number of courts", async () => {
    jest
      .spyOn(Location, "findAll")
      .mockResolvedValue([hall([{ day: "saturday", startTime: "18:00" }])]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(encountersAt(nov28));

    const [result] = await service.hallCapacity(range);

    expect(result.slots[0]).toMatchObject({ capacity: null, planned: 1, free: null });
  });

  it("gives no capacity when the hall rule is switched off in the rules table", async () => {
    jest.spyOn(Rule, "findOne").mockResolvedValue({ activated: false } as never);
    jest.spyOn(Location, "findAll").mockResolvedValue([hall([saturday])]);
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(encountersAt(nov28));

    const [result] = await service.hallCapacity(range);

    expect(Rule.findOne).toHaveBeenCalledWith(
      expect.objectContaining({ where: { group: "change-encounter", name: "LocationRule" } })
    );
    expect(result.slots[0]).toMatchObject({ capacity: null, planned: 1, free: null });
  });

  it("never gives fewer than 0 free places", async () => {
    jest.spyOn(Location, "findAll").mockResolvedValue([hall([saturday])]);
    jest
      .spyOn(EncounterCompetition, "findAll")
      .mockResolvedValue(encountersAt(nov28, nov28, nov28));

    const [result] = await service.hallCapacity(range);

    expect(result.slots[0]).toMatchObject({ capacity: 2, planned: 3, free: 0 });
  });

  it("agrees with the full-hall check: no free place means a move there is refused", async () => {
    jest.spyOn(Location, "findAll").mockResolvedValue([hall([saturday])]);
    const read = jest
      .spyOn(EncounterCompetition, "findAll")
      .mockResolvedValue(encountersAt(nov28, nov28));

    const [result] = await service.hallCapacity(range);
    expect(result.slots[0].free).toBe(0);
    expect(result.slots[1].free).toBe(2);
    // The mocked encounters are the ones the query asks for: these halls, this range.
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { locationId: ["location-1"], date: { [Op.between]: [nov28, dec5] } },
      })
    );

    // The full-hall check counts the other encounters in the slot itself.
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(encountersAt(nov28, nov28));
    const full = await service.locationCapacityErrors({
      encounterId: "moving",
      date: nov28,
      locationId: "location-1",
      season: 2026,
    });
    jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(encountersAt());
    const fits = await service.locationCapacityErrors({
      encounterId: "moving",
      date: dec5,
      locationId: "location-1",
      season: 2026,
    });
    expect(full).toHaveLength(1);
    expect(fits).toEqual([]);
  });
});
