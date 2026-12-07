import {
  EncounterCompetition,
  Game,
  GamePlayerMembership,
  LatestRankingPlace,
  RankingSystem,
  findLatestRankingPlaces,
} from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { Sequelize } from "sequelize-typescript";
import { EncounterGamesGenerationService } from "./encounter-games-generation.service";

// Simple unit tests using jest mocks — no real DB required
jest.mock("@badman/backend-database", () => ({
  EncounterCompetition: { findByPk: jest.fn() },
  Game: { findAll: jest.fn(), create: jest.fn() },
  GamePlayerMembership: { findAll: jest.fn(), bulkCreate: jest.fn(), destroy: jest.fn() },
  findLatestRankingPlaces: jest.fn(),
  RankingSystem: { findOne: jest.fn() },
  Team: {},
}));

const places = findLatestRankingPlaces as jest.Mock;
const byPlayer = (rows: Partial<LatestRankingPlace>[]) =>
  new Map(rows.map((row) => [row.playerId as string, row as LatestRankingPlace]));

describe("EncounterGamesGenerationService", () => {
  let service: EncounterGamesGenerationService;

  beforeEach(() => {
    const mockSequelize = {
      transaction: jest.fn((cb?: (t: unknown) => Promise<unknown>) =>
        typeof cb === "function" ? cb({}) : Promise.resolve({})
      ),
    } as unknown as Sequelize;
    service = new EncounterGamesGenerationService(mockSequelize);
    jest.clearAllMocks();
    (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue([]);
    (GamePlayerMembership.bulkCreate as jest.Mock).mockResolvedValue([]);
    (GamePlayerMembership.destroy as jest.Mock).mockResolvedValue(0);
    places.mockResolvedValue(new Map());
  });

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  describe("generateGames", () => {
    const encounterId = "encounter-uuid";
    const homeTeamId = "home-team-uuid";
    const awayTeamId = "away-team-uuid";

    const mockEncounter = {
      // 20:00 Brussels on Saturday 14 November 2026
      date: new Date("2026-11-14T19:00:00.000Z"),
      home: { type: SubEventTypeEnum.M },
      homeTeamId,
      awayTeamId,
      getAssemblies: jest.fn().mockResolvedValue([
        {
          teamId: homeTeamId,
          assembly: {
            double1: ["p1", "p2"],
            double2: ["p3", "p4"],
            double3: ["p5", "p6"],
            double4: ["p7", "p8"],
            single1: "p9",
            single2: "p10",
            single3: "p11",
            single4: "p12",
          },
        },
        {
          teamId: awayTeamId,
          assembly: {
            double1: ["a1", "a2"],
            double2: ["a3", "a4"],
            double3: ["a5", "a6"],
            double4: ["a7", "a8"],
            single1: "a9",
            single2: "a10",
            single3: "a11",
            single4: "a12",
          },
        },
      ]),
    };

    it("should create 8 games for a men's encounter with no existing games", async () => {
      (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(mockEncounter);
      (Game.findAll as jest.Mock).mockResolvedValueOnce([]); // existing games check
      (Game.create as jest.Mock).mockImplementation((data: Record<string, unknown>) =>
        Promise.resolve({ id: `game-${data["order"]}`, ...data })
      );
      (RankingSystem.findOne as jest.Mock).mockResolvedValue({ id: "system-uuid" });

      const result = await service.generateGames(encounterId);

      expect(Game.create).toHaveBeenCalledTimes(8);
      expect(result).toHaveLength(8);
      expect(result.map((g) => g.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);

      // First slot should be double1 → gameType D
      expect(Game.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ order: 1, gameType: "D", linkType: "competition" }),
        expect.objectContaining({ transaction: expect.anything() })
      );

      // 5th slot should be single1 → gameType S
      expect(Game.create).toHaveBeenNthCalledWith(
        5,
        expect.objectContaining({ order: 5, gameType: "S" }),
        expect.objectContaining({ transaction: expect.anything() })
      );
    });

    it("should be idempotent: skip already-existing orders", async () => {
      (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(mockEncounter);
      // Orders 1-7 already exist (with update mock for gameType correction)
      const existingGames = Array.from({ length: 7 }, (_, i) => ({
        order: i + 1,
        gameType: "D",
        winner: null,
        update: jest.fn().mockResolvedValue(undefined),
      }));
      (Game.findAll as jest.Mock).mockResolvedValueOnce(existingGames);
      (Game.create as jest.Mock).mockResolvedValue({ id: "game-8", order: 8 });
      (RankingSystem.findOne as jest.Mock).mockResolvedValue(null);

      await service.generateGames(encounterId);

      // Only slot 8 should be created
      expect(Game.create).toHaveBeenCalledTimes(1);
      expect(Game.create).toHaveBeenCalledWith(
        expect.objectContaining({ order: 8 }),
        expect.objectContaining({ transaction: expect.anything() })
      );
    });

    it("should use correct game types for MX team slots", async () => {
      // MX order: double1, double2, single1, single3, single2, single4, double3, double4
      // Expected:    D        D        S        S        S        S       MX       MX
      const mxEncounter = {
        ...mockEncounter,
        home: { type: SubEventTypeEnum.MX },
        getAssemblies: jest.fn().mockResolvedValue([]),
      };
      (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(mxEncounter);
      (Game.findAll as jest.Mock).mockResolvedValueOnce([]);
      (Game.create as jest.Mock).mockImplementation((data: Record<string, unknown>) =>
        Promise.resolve({ id: `game-${data["order"]}`, ...data })
      );
      (RankingSystem.findOne as jest.Mock).mockResolvedValue(null);

      await service.generateGames(encounterId);

      const expectedTypes = ["D", "D", "S", "S", "S", "S", "MX", "MX"];
      for (let i = 0; i < 8; i++) {
        expect(Game.create).toHaveBeenNthCalledWith(
          i + 1,
          expect.objectContaining({ gameType: expectedTypes[i] }),
          expect.objectContaining({ transaction: expect.anything() })
        );
      }
    });

    it("creates missing slots but never rewrites existing games of a finished encounter", async () => {
      const finishedEncounter = { ...mockEncounter, finished: true };
      const unplayed = { id: "game-3", order: 3, gameType: "S", winner: 0, update: jest.fn() };
      const existingGames = [
        ...[1, 2, 4, 5, 6].map((order) => ({
          id: `game-${order}`,
          order,
          winner: 1,
          update: jest.fn(),
        })),
        unplayed,
      ];
      (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(finishedEncounter);
      (Game.findAll as jest.Mock).mockResolvedValueOnce(existingGames);
      (Game.create as jest.Mock).mockImplementation((data: Record<string, unknown>) =>
        Promise.resolve({ id: `game-${data["order"]}`, ...data })
      );
      (RankingSystem.findOne as jest.Mock).mockResolvedValue({ id: "system-uuid" });

      await service.generateGames(encounterId);

      expect((Game.create as jest.Mock).mock.calls.map(([data]) => data.order)).toEqual([7, 8]);
      expect(unplayed.update).not.toHaveBeenCalled();
      expect(GamePlayerMembership.destroy).not.toHaveBeenCalled();
      const written = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls.flatMap(
        ([rows]) => rows
      );
      expect(written.map((r: { gameId: string }) => r.gameId)).not.toContain("game-3");
    });

    describe("player memberships (BAD-416, D2)", () => {
      // Men's team order: double1, double2, double3, double4, single1, single2, single3, single4
      const unplayedGames = () =>
        Array.from({ length: 8 }, (_, i) => ({
          id: `game-${i + 1}`,
          order: i + 1,
          gameType: i < 4 ? "D" : "S",
          winner: null,
          update: jest.fn().mockResolvedValue(undefined),
        }));
      /** The memberships the assembly above asks for, with level 5 for everyone. */
      const membershipsFor = (gameId: string, home: string[], away: string[], level = 5) =>
        [
          ...home.map((playerId, i) => ({ gameId, playerId, team: 1, player: i + 1 })),
          ...away.map((playerId, i) => ({ gameId, playerId, team: 2, player: i + 1 })),
        ].map((m) => ({ ...m, systemId: "system-uuid", single: level, double: level, mix: level }));
      const slots: [string[], string[]][] = [
        [
          ["p1", "p2"],
          ["a1", "a2"],
        ],
        [
          ["p3", "p4"],
          ["a3", "a4"],
        ],
        [
          ["p5", "p6"],
          ["a5", "a6"],
        ],
        [
          ["p7", "p8"],
          ["a7", "a8"],
        ],
        [["p9"], ["a9"]],
        [["p10"], ["a10"]],
        [["p11"], ["a11"]],
        [["p12"], ["a12"]],
      ];
      const allPlayerIds = slots.flatMap(([home, away]) => [...home, ...away]);
      const currentMemberships = () =>
        slots.flatMap(([home, away], i) => membershipsFor(`game-${i + 1}`, home, away));

      beforeEach(() => {
        (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(mockEncounter);
        (RankingSystem.findOne as jest.Mock).mockResolvedValue({ id: "system-uuid" });
        places.mockResolvedValue(
          byPlayer(allPlayerIds.map((playerId) => ({ playerId, single: 5, double: 5, mix: 5 })))
        );
      });

      it("does not rewrite slots whose players and levels did not change", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce(unplayedGames());
        (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue(currentMemberships());

        await service.generateGames(encounterId);

        expect(GamePlayerMembership.destroy).not.toHaveBeenCalled();
        expect(GamePlayerMembership.bulkCreate).not.toHaveBeenCalled();
      });

      it("rewrites only the slot whose players changed, in one delete and one insert", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce(unplayedGames());
        const memberships = currentMemberships().filter((m) => m.gameId !== "game-5");
        memberships.push(...membershipsFor("game-5", ["p99"], ["a9"]));
        (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue(memberships);

        await service.generateGames(encounterId);

        expect(GamePlayerMembership.destroy).toHaveBeenCalledTimes(1);
        expect(GamePlayerMembership.destroy).toHaveBeenCalledWith(
          expect.objectContaining({ where: { gameId: ["game-5"] } })
        );
        expect(GamePlayerMembership.bulkCreate).toHaveBeenCalledTimes(1);
        const [rows] = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls[0];
        expect(rows).toEqual(membershipsFor("game-5", ["p9"], ["a9"]));
      });

      it("rewrites a slot when a player's level changed", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce(unplayedGames());
        (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue(currentMemberships());
        places.mockResolvedValue(
          byPlayer(
            allPlayerIds.map((playerId) => ({
              playerId,
              single: playerId === "a10" ? 4 : 5,
              double: 5,
              mix: 5,
            }))
          )
        );

        await service.generateGames(encounterId);

        expect(GamePlayerMembership.destroy).toHaveBeenCalledWith(
          expect.objectContaining({ where: { gameId: ["game-6"] } })
        );
        const [rows] = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls[0];
        expect(rows).toContainEqual(expect.objectContaining({ playerId: "a10", single: 4 }));
        expect(rows.every((r: { gameId: string }) => r.gameId === "game-6")).toBe(true);
      });

      it("rewrites a slot whose memberships are missing, and stores the lowest level without a place (BAD-408)", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce(unplayedGames());
        (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue(
          currentMemberships().filter((m) => m.gameId !== "game-8")
        );
        places.mockResolvedValue(
          byPlayer(
            allPlayerIds
              .filter((id) => id !== "a12")
              .map((playerId) => ({ playerId, single: 5, double: 5, mix: 5 }))
          )
        );

        await service.generateGames(encounterId);

        expect(GamePlayerMembership.destroy).toHaveBeenCalledWith(
          expect.objectContaining({ where: { gameId: ["game-8"] } })
        );
        const [rows] = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls[0];
        expect(rows).toEqual([
          expect.objectContaining({ playerId: "p12", team: 1, player: 1, single: 5 }),
          expect.objectContaining({
            playerId: "a12",
            team: 2,
            player: 1,
            single: 12,
            double: 12,
            mix: 12,
          }),
        ]);
      });

      it("looks up the places on the playing date of all players in one query (BAD-407)", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce([]);
        (Game.create as jest.Mock).mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: `game-${data["order"]}`, ...data })
        );

        await service.generateGames(encounterId);

        expect(places).toHaveBeenCalledTimes(1);
        const [options] = places.mock.calls[0];
        expect(options.systemId).toBe("system-uuid");
        expect(options.onOrBefore).toBe("2026-11-14");
        expect(options.updatePossibleOnly).toBeUndefined();
        expect([...options.playerIds].sort()).toEqual([...allPlayerIds].sort());
        expect(GamePlayerMembership.bulkCreate).toHaveBeenCalledTimes(1);
        const [rows] = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls[0];
        expect(rows).toHaveLength(allPlayerIds.length);
        expect(GamePlayerMembership.destroy).not.toHaveBeenCalled();
      });

      it("returns the games without reading them again", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce(unplayedGames().slice(0, 6));
        (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue(currentMemberships());
        (Game.create as jest.Mock).mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: `game-${data["order"]}`, ...data })
        );

        const result = await service.generateGames(encounterId);

        expect(Game.findAll).toHaveBeenCalledTimes(1);
        expect(result.map((g) => g.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      });

      it("finds a player's place whatever the case of the id in the assembly", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce([]);
        (Game.create as jest.Mock).mockImplementation((data: Record<string, unknown>) =>
          Promise.resolve({ id: `game-${data["order"]}`, ...data })
        );
        places.mockResolvedValue(
          byPlayer(
            allPlayerIds.map((playerId) => ({ playerId: playerId.toLowerCase(), single: 5 }))
          )
        );
        const upper = {
          ...mockEncounter,
          getAssemblies: jest
            .fn()
            .mockResolvedValue([{ teamId: homeTeamId, assembly: { single1: "P9" } }]),
        };
        (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(upper);

        await service.generateGames(encounterId);

        const [rows] = (GamePlayerMembership.bulkCreate as jest.Mock).mock.calls[0];
        expect(rows).toContainEqual(expect.objectContaining({ playerId: "P9", single: 5 }));
      });

      it("does not rewrite a slot when only the case of a player id differs from the stored row", async () => {
        (Game.findAll as jest.Mock).mockResolvedValueOnce(unplayedGames());
        // Postgres returns UUIDs in lower case; an assembly may hold them in upper case.
        (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue(currentMemberships());
        const [home, away] = await mockEncounter.getAssemblies();
        const upper = {
          ...mockEncounter,
          getAssemblies: jest
            .fn()
            .mockResolvedValue([
              { ...home, assembly: { ...home.assembly, single1: "P9", double1: ["P1", "p2"] } },
              away,
            ]),
        };
        (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(upper);

        await service.generateGames(encounterId);

        expect(GamePlayerMembership.destroy).not.toHaveBeenCalled();
        expect(GamePlayerMembership.bulkCreate).not.toHaveBeenCalled();
      });

      it("returns games ordered like the database: by order, null orders last", async () => {
        const games = unplayedGames();
        const extra = [
          { ...games[0], id: "dup-1" },
          { ...games[1], id: "no-order", order: null },
        ];
        (Game.findAll as jest.Mock).mockResolvedValueOnce([extra[1], ...games.reverse(), extra[0]]);
        (GamePlayerMembership.findAll as jest.Mock).mockResolvedValue(currentMemberships());

        const result = await service.generateGames(encounterId);

        expect(result.map((g) => g.order)).toEqual([1, 1, 2, 3, 4, 5, 6, 7, 8, null]);
      });

      it("reads no memberships, places or ranking system when no slot needs players", async () => {
        const finished = { ...mockEncounter, finished: true };
        (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(finished);
        (Game.findAll as jest.Mock).mockResolvedValueOnce(
          unplayedGames().map((g) => ({ ...g, winner: 1 }))
        );

        await service.generateGames(encounterId);

        expect(RankingSystem.findOne).not.toHaveBeenCalled();
        expect(GamePlayerMembership.findAll).not.toHaveBeenCalled();
        expect(places).not.toHaveBeenCalled();
      });
    });

    it("should throw NotFoundException when encounter is not found", async () => {
      (EncounterCompetition.findByPk as jest.Mock).mockResolvedValue(null);

      await expect(service.generateGames(encounterId)).rejects.toThrow(
        "EncounterCompetition not found"
      );
    });
  });
});
