import "reflect-metadata";
import * as databaseExports from "@badman/backend-database";
import {
  Game,
  GamePlayerMembership,
  Player,
  RankingPlace,
  RankingPoint,
  RankingSystem,
} from "@badman/backend-database";
import { GameType } from "@badman/utils";
import moment from "moment";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { BelgiumFlandersPlacesService } from "./belgium-flanders-places.service";

/** The places calculation on in-memory SQLite (BAD-417, E2). */
describe("BelgiumFlandersPlacesService.newPlaceForPlayer", () => {
  let sequelize: Sequelize;
  let system: RankingSystem;
  let gameQueries = 0;
  const service = new BelgiumFlandersPlacesService();

  const stop = new Date("2026-11-29T00:00:00.000Z");
  const start = new Date("2025-11-30T00:00:00.000Z");
  const weeksBefore = (date: Date, weeks: number) =>
    new Date(date.getTime() - weeks * 7 * 24 * 3600 * 1000);

  const player = () =>
    Player.create(
      { firstName: "p", lastName: "test", memberId: `${Math.random()}`, gender: "M" },
      { hooks: false }
    );

  async function game(
    playerId: string,
    gameType: GameType,
    playedAt: Date,
    points: number,
    differenceInLevel = 0,
    id?: string
  ) {
    const created = await Game.create({ id, gameType, playedAt }, { hooks: false });
    await GamePlayerMembership.create(
      { gameId: created.id, playerId, team: 1, player: 1, systemId: system.id },
      { hooks: false }
    );
    await RankingPoint.create(
      { gameId: created.id, playerId, systemId: system.id, points, differenceInLevel },
      { hooks: false }
    );
  }

  const place = async (playerId: string) =>
    RankingPlace.findOne({ where: { playerId, systemId: system.id, rankingDate: stop } });

  beforeAll(async () => {
    const models = Object.values(databaseExports).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({
      dialect: "sqlite",
      storage: ":memory:",
      models,
      logging: (sql: string) => {
        if (/FROM `event\.Games`/.test(sql) || /FROM "event"\."Games"/.test(sql)) {
          gameQueries++;
        }
      },
    });
    await sequelize.sync({ force: true });
    system = await RankingSystem.create(
      {
        name: "test",
        amountOfLevels: 12,
        periodAmount: 52,
        periodUnit: "weeks",
        inactivityAmount: 103,
        inactivityUnit: "weeks",
        gamesForInactivty: 3,
        differenceForUpgradeSingle: 1,
        differenceForUpgradeDouble: 1,
        differenceForUpgradeMix: 1,
        differenceForDowngradeSingle: 0,
        differenceForDowngradeDouble: 0,
        differenceForDowngradeMix: 0,
      },
      { hooks: false }
    );
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(() => {
    gameQueries = 0;
  });

  it("calculates each game type from its own games in the period", async () => {
    const p = await player();
    for (const weeks of [1, 2, 3, 4]) {
      await game(p.id, GameType.S, weeksBefore(stop, weeks), 50);
    }
    for (const weeks of [1, 2, 3, 4]) {
      await game(p.id, GameType.D, weeksBefore(stop, weeks), 200);
    }
    // Before the period: does not count for points
    await game(p.id, GameType.S, weeksBefore(start, 1), 900);

    await service.newPlaceForPlayer(p, system, stop, start, {});

    expect(await place(p.id)).toMatchObject({
      singlePoints: 50,
      doublePoints: 200,
      mixPoints: 0,
      single: 12,
      updatePossible: false,
    });
  });

  // A 0-point game lowers the average: 70 alone gives 70, with a 0 it gives 35.
  it("counts a game on the first day of the period", async () => {
    const p = await player();
    await game(p.id, GameType.S, weeksBefore(stop, 1), 70);
    await game(p.id, GameType.S, start, 0);

    await service.newPlaceForPlayer(p, system, stop, start, {});

    expect((await place(p.id))?.singlePoints).toBe(35);
  });

  it("counts a game on the calculation date and none after it", async () => {
    const p = await player();
    await game(p.id, GameType.S, weeksBefore(stop, 1), 70);
    await game(p.id, GameType.S, stop, 0);
    await game(p.id, GameType.S, new Date(stop.getTime() + 1000), 900);

    await service.newPlaceForPlayer(p, system, stop, start, {});

    expect((await place(p.id))?.singlePoints).toBe(35);
  });

  it("checks inactivity over the longer inactivity window, per game type", async () => {
    const p = await player();
    // Doubles: 2 in the period, 2 more before it but inside 103 weeks: active
    await game(p.id, GameType.D, weeksBefore(stop, 2), 100);
    await game(p.id, GameType.D, weeksBefore(stop, 3), 100);
    await game(p.id, GameType.D, weeksBefore(start, 10), 100);
    await game(p.id, GameType.D, weeksBefore(start, 20), 100);
    // Mix: 1 in the period, nothing else: inactive
    await game(p.id, GameType.MX, weeksBefore(stop, 2), 100);
    // Singles: only games older than the inactivity window: inactive
    await game(p.id, GameType.S, weeksBefore(stop, 110), 100);

    await service.newPlaceForPlayer(p, system, stop, start, {});

    expect(await place(p.id)).toMatchObject({
      doubleInactive: false,
      mixInactive: true,
      singleInactive: true,
    });
  });

  it("counts a game on the first day of the inactivity window", async () => {
    const p = await player();
    // 3 games, the 4th on the edge: active only when the edge counts
    await game(p.id, GameType.D, weeksBefore(stop, 2), 100);
    await game(p.id, GameType.D, weeksBefore(stop, 3), 100);
    await game(p.id, GameType.D, weeksBefore(start, 10), 100);
    await game(p.id, GameType.D, moment(stop).subtract(103, "weeks").toDate(), 100);

    await service.newPlaceForPlayer(p, system, stop, start, {});

    expect((await place(p.id))?.doubleInactive).toBe(false);
  });

  it("reads the whole period when the inactivity window is shorter", async () => {
    const p = await player();
    await system.update({ inactivityAmount: 26 });
    try {
      // Within 26 weeks only the 0-point game: inactive. The period still
      // holds all three: (0 + 100 + 100) / 3 = 67.
      await game(p.id, GameType.MX, weeksBefore(stop, 1), 0);
      await game(p.id, GameType.MX, weeksBefore(stop, 30), 100);
      await game(p.id, GameType.MX, weeksBefore(stop, 40), 100);

      await service.newPlaceForPlayer(p, system, stop, start, {});

      expect(await place(p.id)).toMatchObject({ mixPoints: 67, mixInactive: true });
    } finally {
      await system.update({ inactivityAmount: 103 });
    }
  });

  it("uses the latest games first when the system limits the games to use", async () => {
    const p = await player();
    await system.update({ latestXGamesToUse: 2 });
    try {
      await game(p.id, GameType.S, weeksBefore(stop, 1), 10);
      await game(p.id, GameType.S, weeksBefore(stop, 2), 20);
      await game(p.id, GameType.S, weeksBefore(stop, 3), 900);

      await service.newPlaceForPlayer(p, system, stop, start, {});

      expect((await place(p.id))?.singlePoints).toBe(20);
    } finally {
      await system.update({ latestXGamesToUse: null as unknown as number });
    }
  });

  it("breaks a tie in playedAt on the game id, newest id first (BAD-417, E2)", async () => {
    // Games of one encounter share playedAt. The lower id is stored first, so
    // without the tiebreaker the database returns it first.
    const p = await player();
    await system.update({ latestXGamesToUse: 1 });
    try {
      const playedAt = weeksBefore(stop, 1);
      await game(p.id, GameType.S, playedAt, 30, 0, "00000000-0000-4000-8000-000000000001");
      await game(p.id, GameType.S, playedAt, 70, 0, "ffffffff-ffff-4fff-bfff-ffffffffffff");

      await service.newPlaceForPlayer(p, system, stop, start, {});

      expect((await place(p.id))?.singlePoints).toBe(70);
    } finally {
      await system.update({ latestXGamesToUse: null as unknown as number });
    }
  });

  it("reads the player's games once (BAD-417, E2)", async () => {
    const p = await player();
    await game(p.id, GameType.S, weeksBefore(stop, 1), 50);

    await service.newPlaceForPlayer(p, system, stop, start, {});

    expect(gameQueries).toBe(1);
  });
});
