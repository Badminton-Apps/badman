import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import { Club, EncounterCompetition } from "@badman/backend-database";
import { Test, TestingModule } from "@nestjs/testing";
import { Op } from "sequelize";
import { GameExportService } from "./game-export.service";

describe("GameExportService", () => {
  let service: GameExportService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [GameExportService],
    }).compile();

    service = module.get<GameExportService>(GameExportService);
  });

  afterEach(() => jest.restoreAllMocks());

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  // The export sends the encounters that belong to the season: 1 July 00:00
  // Brussels time (30 June 22:00 UTC) up to the last moment of 30 June, so an
  // exceptional May encounter and one on 31 August land in their own season
  // (BAD-397) and an encounter at 1 July 00:00 is exported once.
  it("exports the encounters of the season, 1 July up to and including 30 June", async () => {
    jest.spyOn(Club, "findByPk").mockResolvedValue({
      name: "Club 1",
      getTeams: jest.fn().mockResolvedValue([{ id: "team-1" }]),
    } as unknown as Club);
    const findAll = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([]);

    await service.getGames(2026, "club-1");

    const [from, to] = (findAll.mock.calls[0][0] as { where: { date: Record<symbol, Date[]> } })
      .where.date[Op.between];
    expect(from.toISOString()).toBe("2026-06-30T22:00:00.000Z");
    expect(to.toISOString()).toBe("2027-06-30T21:59:59.999Z");
  });
});

// The season logic no longer depends on the server timezone (BAD-391).
alsoRunInTimezone(__filename, "UTC");
