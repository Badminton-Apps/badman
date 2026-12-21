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
import { ConfigModule } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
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
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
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
