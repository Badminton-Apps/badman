import "reflect-metadata";
import * as databaseExports from "@badman/backend-database";
import {
  Game,
  GamePlayerMembership,
  Player,
  RankingPoint,
  RankingSystem,
} from "@badman/backend-database";
import { GameType, RankingSystems } from "@badman/utils";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { BelgiumFlandersPointsService } from "./belgium-flanders-points.service";

/**
 * How the points calculation stores a game's points, on in-memory SQLite
 * (BAD-417, E3). The point values themselves are covered by
 * belgium-flanders-points.service.spec.ts.
 */
describe("BelgiumFlandersPointsService storing points", () => {
  let sequelize: Sequelize;
  let system: RankingSystem;
  let otherSystem: RankingSystem;
  let pointQueries = 0;
  const service = new BelgiumFlandersPointsService();
  const playedAt = new Date("2026-11-18T19:00:00.000Z");

  const newSystem = async (name: string) => {
    const created = await RankingSystem.create(
      {
        name,
        rankingSystem: RankingSystems.BVL,
        amountOfLevels: 12,
        procentWinning: 75,
        procentWinningPlus1: 50,
        procentLosing: 30,
        maxDiffLevels: 2,
      },
      { hooks: false }
    );
    // As the points job: the system as read from the database.
    return (await RankingSystem.findByPk(created.id)) as RankingSystem;
  };

  /** A played game, every player on level 12, team 1 wins. */
  async function playedGame(gameType = GameType.S) {
    const game = await Game.create(
      { gameType, playedAt, winner: 1, set1Team1: 21, set1Team2: 15 },
      { hooks: false }
    );
    const slots =
      gameType === GameType.S
        ? [
            [1, 1],
            [2, 1],
          ]
        : [
            [1, 1],
            [1, 2],
            [2, 1],
            [2, 2],
          ];
    for (const [team, player] of slots) {
      const created = await Player.create(
        { firstName: "p", lastName: "test", memberId: `${Math.random()}` },
        { hooks: false }
      );
      await GamePlayerMembership.create(
        { gameId: game.id, playerId: created.id, team, player, single: 12, double: 12, mix: 12 },
        { hooks: false }
      );
    }
    return load(game.id);
  }

  // As the points job: the game with its players.
  const load = async (gameId: string) =>
    (await Game.findByPk(gameId, { include: [{ model: Player }] })) as Game;

  const pointsOf = (game: Game, systemId = system.id) =>
    RankingPoint.findAll({ where: { gameId: game.id, systemId }, order: [["points", "DESC"]] });

  beforeAll(async () => {
    const models = Object.values(databaseExports).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({
      dialect: "sqlite",
      storage: ":memory:",
      models,
      logging: (sql: string) => {
        if (sql.includes("RankingPoints")) {
          pointQueries++;
        }
      },
    });
    await sequelize.sync({ force: true });
    system = await newSystem("primary");
    otherSystem = await newSystem("other");
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(() => {
    pointQueries = 0;
  });

  it("stores a point for each player of a new game", async () => {
    const game = await playedGame();

    await service.createRankingPointforGame(system, game);

    const points = await pointsOf(game);
    expect(points).toHaveLength(2);
    expect(points[0]).toMatchObject({ points: 50, rankingDate: playedAt });
    expect(points[1]).toMatchObject({ points: 0, rankingDate: playedAt });
  });

  it("stores the points of all four players of a doubles game", async () => {
    const game = await playedGame(GameType.D);

    await service.createRankingPointforGame(system, game);

    expect((await pointsOf(game)).map((p) => p.points)).toEqual([50, 50, 0, 0]);
  });

  it("updates the points a game already has, without adding rows or moving their date", async () => {
    const game = await playedGame();
    const [winner, loser] = [...(game.players ?? [])].sort(
      (a, b) => (a.GamePlayerMembership?.team ?? 0) - (b.GamePlayerMembership?.team ?? 0)
    );
    // Points from before the game moved to another date
    const movedFrom = new Date("2026-10-01T19:00:00.000Z");
    await RankingPoint.bulkCreate([
      {
        gameId: game.id,
        systemId: system.id,
        playerId: winner.id,
        points: 10,
        rankingDate: movedFrom,
      },
      {
        gameId: game.id,
        systemId: system.id,
        playerId: loser.id,
        points: 0,
        differenceInLevel: 3,
        rankingDate: movedFrom,
      },
    ]);

    await service.createRankingPointforGame(system, game);

    const points = await pointsOf(game);
    expect(points).toHaveLength(2);
    expect(points[0]).toMatchObject({ playerId: winner.id, points: 50, rankingDate: movedFrom });
    expect(points[1]).toMatchObject({ playerId: loser.id, points: 0, rankingDate: movedFrom });
    expect(Number(points[1].differenceInLevel)).toBe(0);
  });

  it("leaves points that did not change alone", async () => {
    const game = await playedGame();
    await service.createRankingPointforGame(system, game);
    const before = (await pointsOf(game)).map((p) => p.updatedAt?.getTime());

    await new Promise((resolve) => setTimeout(resolve, 5));
    await service.createRankingPointforGame(system, await load(game.id));

    expect((await pointsOf(game)).map((p) => p.updatedAt?.getTime())).toEqual(before);
  });

  it("only touches the points of its own system", async () => {
    const game = await playedGame();
    const [player] = game.players ?? [];
    await RankingPoint.create({
      gameId: game.id,
      systemId: otherSystem.id,
      playerId: player.id,
      points: 7,
      rankingDate: playedAt,
    });

    await service.createRankingPointforGame(system, game);

    expect((await pointsOf(game, otherSystem.id)).map((p) => p.points)).toEqual([7]);
    expect(await pointsOf(game)).toHaveLength(2);
  });

  it("returns the calculated points", async () => {
    const game = await playedGame();

    const points = await service.createRankingPointforGame(system, game);

    expect(points.map((p) => p.points).sort()).toEqual([0, 50]);
  });

  it("stores a game's points with one query, new or existing (BAD-417, E3)", async () => {
    const game = await playedGame(GameType.D);
    pointQueries = 0;
    await service.createRankingPointforGame(system, game);
    expect(pointQueries).toBe(1);

    pointQueries = 0;
    await service.createRankingPointforGame(system, await load(game.id));
    expect(pointQueries).toBe(1);
  });
});
