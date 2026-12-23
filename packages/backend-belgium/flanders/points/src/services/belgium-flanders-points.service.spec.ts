import {
  DatabaseModule,
  Game,
  GameBuilder,
  Player,
  PlayerBuilder,
  RankingPoint,
  RankingSystem,
  SystemBuilder,
  SystemGroupBuilder,
  RankingPlaceBuilder,
} from "@badman/backend-database";
import { GameType, RankingSystems } from "@badman/utils";
import { ConfigModule } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { Sequelize } from "sequelize-typescript";

import {
  EXISTING_POINT_ATTRIBUTES,
  BelgiumFlandersPointsService,
} from "./belgium-flanders-points.service";

describe("BelgiumFlandersPointsService", () => {
  let service: BelgiumFlandersPointsService;
  let system: RankingSystem;
  let module: TestingModule;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      providers: [BelgiumFlandersPointsService],
      imports: [
        DatabaseModule,
        ConfigModule.forRoot({
          envFilePath: ".env.test",
        }),
      ],
    }).compile();

    service = module.get<BelgiumFlandersPointsService>(BelgiumFlandersPointsService);

    // Setup db
    const sequelize = module.get<Sequelize>(Sequelize);
    await sequelize.sync({ force: true });

    const group = SystemGroupBuilder.Create();
    system = await SystemBuilder.Create(RankingSystems.BVL, 12, 75, 50)
      .WithMaxDiffLevels(2)
      .AsPrimary()
      .WithGroup(group)
      .Build();
  }, 50000);

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  describe("Single", () => {
    it("type: S - Won: 1 - LevelDiff: 0", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(1)
        .WithGameType(GameType.S)
        .WithSet(21, 15)
        .WithSet(21, 15)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(2);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(253);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(0);
    });

    it("a deleted player keeps their level in the game (BAD-475)", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(1)
        .WithGameType(GameType.S)
        .WithSet(21, 15)
        .WithSet(21, 15)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();
      await Player.update(
        { deletedAt: new Date() },
        { where: { id: "e7010758-286c-441a-b942-96d49446cb4b" } }
      );
      // Without its players loaded, so the service reads them.
      const game = (await Game.findByPk(game1.id)) as Game;

      // Act
      await service.createRankingPointforGame(system, game);

      // Assert: the same points as against an active player of level 8.
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(2);
      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(253);
    });

    it("type: S - Won: 2 - LevelDiff: 0", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(2)
        .WithSet(15, 21)
        .WithSet(15, 21)
        .WithGameType(GameType.S)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(2);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(0);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(253);
    });

    it("type: S - Won: 1 - LevelDiff: +2", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(1)
        .WithSet(21, 15)
        .WithSet(21, 15)
        .WithGameType(GameType.S)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(6, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(2);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(253);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(0);
      expect(t2p1Points?.differenceInLevel).toBe(-2);
    });

    it("type: S - Won: 2 - LevelDiff: +2", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(2)
        .WithSet(15, 21)
        .WithSet(15, 21)
        .WithGameType(GameType.S)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(6, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(2);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(0);
      expect(t1p1Points?.differenceInLevel).toBe(2);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(570);
      expect(t2p1Points?.differenceInLevel).toBe(0);
    });
    it("type: S - Won: 2 - LevelDiff: +2 - New player", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(2)
        .WithSet(15, 21)
        .WithSet(15, 21)
        .WithGameType(GameType.S)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(6, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b").WithName("player1", "team2")
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(2);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(0);
      expect(t1p1Points?.differenceInLevel).toBe(6);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(570);
      expect(t2p1Points?.differenceInLevel).toBe(0);
    });
  });

  describe("Double", () => {
    it("type: D - Won: 1 - LevelDiff: 0", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(1)
        .WithGameType(GameType.D)
        .WithSet(21, 15)
        .WithSet(21, 15)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          1,
          2,
          PlayerBuilder.Create("0d5ba7bc-7bc7-42c6-b96f-8572674c3289")
            .WithName("player2", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 5, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          2,
          PlayerBuilder.Create("0d91912b-d31c-4d02-915e-ef00007c9ca6")
            .WithName("player2", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 5, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(4);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(554);
      const t1p2Points = points.find((p) => p.playerId === "0d5ba7bc-7bc7-42c6-b96f-8572674c3289");
      expect(t1p2Points?.points).toBe(554);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(0);
      const t2p2Points = points.find((p) => p.playerId === "0d91912b-d31c-4d02-915e-ef00007c9ca6");
      expect(t2p2Points?.points).toBe(0);
    });

    it("type: D - Won: 2 - LevelDiff: 0", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(2)
        .WithSet(15, 21)
        .WithSet(15, 21)
        .WithGameType(GameType.D)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          1,
          2,
          PlayerBuilder.Create("0d5ba7bc-7bc7-42c6-b96f-8572674c3289")
            .WithName("player2", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 5, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          2,
          PlayerBuilder.Create("0d91912b-d31c-4d02-915e-ef00007c9ca6")
            .WithName("player2", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 5, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(4);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(0);
      const t1p2Points = points.find((p) => p.playerId === "0d5ba7bc-7bc7-42c6-b96f-8572674c3289");
      expect(t1p2Points?.points).toBe(0);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(554);
      const t2p2Points = points.find((p) => p.playerId === "0d91912b-d31c-4d02-915e-ef00007c9ca6");
      expect(t2p2Points?.points).toBe(554);
    });

    it("type: D - Won: 1 - LevelDiff: +2", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(1)
        .WithSet(21, 15)
        .WithSet(21, 15)
        .WithGameType(GameType.D)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 6, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          1,
          2,
          PlayerBuilder.Create("0d5ba7bc-7bc7-42c6-b96f-8572674c3289")
            .WithName("player2", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 6, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          2,
          PlayerBuilder.Create("0d91912b-d31c-4d02-915e-ef00007c9ca6")
            .WithName("player2", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(4);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(253);
      expect(t1p1Points?.differenceInLevel).toBe(0);
      const t1p2Points = points.find((p) => p.playerId === "0d5ba7bc-7bc7-42c6-b96f-8572674c3289");
      expect(t1p2Points?.points).toBe(253);
      expect(t1p2Points?.differenceInLevel).toBe(0);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(0);
      expect(t2p1Points?.differenceInLevel).toBe(-2);
      const t2p2Points = points.find((p) => p.playerId === "0d91912b-d31c-4d02-915e-ef00007c9ca6");
      expect(t2p2Points?.points).toBe(0);
      expect(t2p2Points?.differenceInLevel).toBe(-2);
    });

    it("type: D - Won: 2 - LevelDiff: +2", async () => {
      // Arrange
      const game1 = await GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(2)
        .WithSet(15, 21)
        .WithSet(15, 21)
        .WithGameType(GameType.D)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create("3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e")
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 6, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          1,
          2,
          PlayerBuilder.Create("0d5ba7bc-7bc7-42c6-b96f-8572674c3289")
            .WithName("player2", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 6, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create("e7010758-286c-441a-b942-96d49446cb4b")
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          2,
          PlayerBuilder.Create("0d91912b-d31c-4d02-915e-ef00007c9ca6")
            .WithName("player2", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

      // Act
      await service.createRankingPointforGame(system, game1);

      // Assert
      const points = await RankingPoint.findAll();
      expect(points.length).toBe(4);

      const t1p1Points = points.find((p) => p.playerId === "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e");
      expect(t1p1Points?.points).toBe(0);
      expect(t1p1Points?.differenceInLevel).toBe(2);
      const t1p2Points = points.find((p) => p.playerId === "0d5ba7bc-7bc7-42c6-b96f-8572674c3289");
      expect(t1p2Points?.points).toBe(0);
      expect(t1p2Points?.differenceInLevel).toBe(2);

      const t2p1Points = points.find((p) => p.playerId === "e7010758-286c-441a-b942-96d49446cb4b");
      expect(t2p1Points?.points).toBe(570);
      expect(t2p1Points?.differenceInLevel).toBe(0);
      const t2p2Points = points.find((p) => p.playerId === "0d91912b-d31c-4d02-915e-ef00007c9ca6");
      expect(t2p2Points?.points).toBe(570);
      expect(t2p2Points?.differenceInLevel).toBe(0);
    });
  });

  describe("Existing points", () => {
    const winnerId = "3cb27f2f-6f38-4dcd-b189-eeaf86df9e4e";
    const loserId = "e7010758-286c-441a-b942-96d49446cb4b";

    const buildGame = () =>
      GameBuilder.Create()
        .WithDate(new Date("2021-10-15"))
        .WithWinner(1)
        .WithSet(21, 15)
        .WithSet(21, 15)
        .WithGameType(GameType.S)
        .WithPlayer(
          1,
          1,
          PlayerBuilder.Create(winnerId)
            .WithName("player1", "team1")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(6, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .WithPlayer(
          2,
          1,
          PlayerBuilder.Create(loserId)
            .WithName("player1", "team2")
            .WithRanking(
              RankingPlaceBuilder.Create()
                .WithSystemId(system.id)
                .WithRanking(8, 8, 8)
                .WithDate(new Date("2021-10-10"))
            )
        )
        .Build();

    /**
     * Postgres returns DECIMAL columns as strings; the test database returns
     * numbers. Load the existing points the way Postgres does.
     */
    const pointsAsPostgres = async (gameId: string) =>
      (await RankingPoint.findAll({ where: { gameId } })).map((row) =>
        RankingPoint.build(
          {
            ...row.get({ plain: true }),
            differenceInLevel:
              row.differenceInLevel == null ? row.differenceInLevel : `${row.differenceInLevel}`,
          } as never,
          { isNewRecord: false, raw: true }
        )
      );

    const spyOnQueries = () => jest.spyOn(RankingPoint.sequelize as Sequelize, "query");
    /** The queries on RankingPoints (reading the game's players is another one). */
    const pointQueries = (query: ReturnType<typeof spyOnQueries>) =>
      query.mock.calls.filter(([sql]) => `${sql}`.includes("RankingPoints")).length;

    afterEach(() => jest.restoreAllMocks());

    it("writes nothing for existing points that did not change (BAD-416, D3)", async () => {
      const game = await buildGame();
      await service.createRankingPointforGame(system, game);
      const existingPoints = await pointsAsPostgres(game.id);

      const query = spyOnQueries();
      await service.createRankingPointforGame(system, game, { existingPoints });

      expect(pointQueries(query)).toBe(0);
    });

    it("uses the existing points it is given instead of reading them (BAD-416, D3)", async () => {
      const game = await buildGame();
      await service.createRankingPointforGame(system, game);
      const existingPoints = await RankingPoint.findAll({ where: { gameId: game.id } });

      const findAll = jest.spyOn(RankingPoint, "findAll");
      const save = jest.spyOn(RankingPoint.prototype, "save");

      await service.createRankingPointforGame(system, game, { existingPoints });

      expect(findAll).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });

    it("creates the points missing from the existing points it is given", async () => {
      const game = await buildGame();
      await service.createRankingPointforGame(system, game);
      const existingPoints = await RankingPoint.findAll({ where: { playerId: winnerId } });
      await RankingPoint.destroy({ where: { playerId: loserId } });

      await service.createRankingPointforGame(system, game, { existingPoints });

      const points = await RankingPoint.findAll({ where: { gameId: game.id } });
      expect(points.map((p) => p.playerId).sort()).toEqual([winnerId, loserId].sort());
    });

    it("updates a changed point it is given with the sync's attribute list instead of adding one", async () => {
      const game = await buildGame();
      await service.createRankingPointforGame(system, game);
      await RankingPoint.update({ differenceInLevel: -1 }, { where: { playerId: loserId } });
      // The attributes the competition point step loads (gamePoints.ts)
      const existingPoints = await RankingPoint.findAll({
        attributes: [...EXISTING_POINT_ATTRIBUTES],
        where: { gameId: game.id, systemId: system.id },
      });

      await service.createRankingPointforGame(system, game, { existingPoints });

      const points = await RankingPoint.findAll({ where: { gameId: game.id } });
      expect(points).toHaveLength(2);
      const loser = points.find((p) => p.playerId === loserId);
      expect(Number(loser?.differenceInLevel)).toBe(-2);
    });

    it("writes existing points whose difference in level changed", async () => {
      const game = await buildGame();
      await service.createRankingPointforGame(system, game);
      await RankingPoint.update({ differenceInLevel: -1 }, { where: { playerId: loserId } });
      const existingPoints = await pointsAsPostgres(game.id);

      const query = spyOnQueries();
      await service.createRankingPointforGame(system, game, { existingPoints });

      expect(pointQueries(query)).toBe(1);
      jest.restoreAllMocks();
      const loser = await RankingPoint.findOne({ where: { playerId: loserId } });
      expect(Number(loser?.differenceInLevel)).toBe(-2);
    });
  });
});
