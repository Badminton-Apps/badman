import "reflect-metadata";
import * as db from "@badman/backend-database";
import {
  DrawCompetition,
  DrawTournament,
  EncounterCompetition,
  EventCompetition,
  EventTournament,
  Game,
  RankingGroup,
  RankingSystem,
  SubEventCompetition,
  SubEventTournament,
  softDelete,
} from "@badman/backend-database";
import { BelgiumFlandersPointsService } from "@badman/belgium-flanders-points";
import { GameLinkType, GameType, LevelType, SubEventTypeEnum } from "@badman/utils";
import { Queue } from "bull";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { PointsService } from "./points.service";

/**
 * A period calculation deletes the points of its period and queues a job per game. The games of
 * a removed event are hidden (BAD-506), but they keep their points, so a restore makes them
 * count again: the calculation also queues them.
 */
describe("PointsService for removed events (BAD-506)", () => {
  let sequelize: Sequelize;
  let service: PointsService;
  let queued: string[];

  beforeAll(async () => {
    const models = Object.values(db).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
  });

  afterAll(() => sequelize.close());

  beforeEach(() => {
    queued = [];
    const queue = {
      add: jest.fn(async (_name: string, data: { gameId: string }) => {
        queued.push(data.gameId);
        return { finished: async () => undefined, remove: async () => undefined };
      }),
    } as unknown as Queue;
    service = new PointsService(queue, {} as BelgiumFlandersPointsService);
  });

  it("also queues the games of a removed competition and tournament", async () => {
    const system = await RankingSystem.create({
      name: "BV 506",
      calculationIntervalAmount: 1,
      calculationIntervalUnit: "months",
    } as never);
    const group = await RankingGroup.create({ name: "Group 506" } as never);
    await system.$add("rankingGroups", group);
    const playedAt = new Date("2026-11-20T10:00:00Z");

    const competition = await EventCompetition.create({
      name: "Removed competition",
      season: 2026,
      type: LevelType.PROV,
      official: true,
    });
    const subC = await SubEventCompetition.create({
      name: "A",
      eventType: SubEventTypeEnum.MX,
      eventId: competition.id,
    });
    await group.addSubEventCompetition(subC);
    const drawC = await DrawCompetition.create({ name: "A", subeventId: subC.id });
    const encounter = await EncounterCompetition.create({ drawId: drawC.id, date: playedAt });
    const gameC = await Game.create({
      linkId: encounter.id,
      linkType: GameLinkType.COMPETITION,
      playedAt,
    });

    const tournament = await EventTournament.create({ name: "Removed tournament", season: 2026 });
    const subT = await SubEventTournament.create({
      name: "B",
      eventType: SubEventTypeEnum.MX,
      gameType: GameType.D,
      eventId: tournament.id,
    });
    await group.addSubEventTournament(subT);
    const drawT = await DrawTournament.create({ name: "B", subeventId: subT.id });
    const gameT = await Game.create({
      linkId: drawT.id,
      linkType: GameLinkType.TOURNAMENT,
      playedAt,
    });

    await sequelize.transaction(async (t) => {
      await softDelete("EventCompetition", [competition.id], undefined, t);
      await softDelete("EventTournament", [tournament.id], undefined, t);
    });
    expect(await Game.findByPk(gameC.id)).toBeNull();

    await service.createRankingPointsForPeriod({
      system,
      calcDate: new Date("2026-12-01T00:00:00Z"),
    });

    expect(queued.sort()).toEqual([gameC.id, gameT.id].sort());
  });
});
