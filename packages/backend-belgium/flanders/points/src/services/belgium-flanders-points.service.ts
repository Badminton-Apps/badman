import {
  Game,
  GamePlayerMembership,
  Player,
  RankingPlace,
  RankingPoint,
  RankingSystem,
} from "@badman/backend-database";
import { GameStatus, GameType, getRankingProtected, Ranking } from "@badman/utils";
import { Injectable } from "@nestjs/common";
import { Op, Transaction } from "sequelize";

/**
 * Whether a stored value equals a calculated one. `differenceInLevel` is a
 * DECIMAL column, which Postgres returns as a string (BAD-416, D3).
 */
const sameValue = (stored: unknown, calculated: unknown): boolean => {
  if (stored == null || calculated == null) {
    return stored == calculated;
  }
  return Number(stored) === Number(calculated);
};

/**
 * The RankingPoint attributes to load for `existingPoints` of
 * createRankingPointforGame (BAD-416, D3). Load them with this list: without
 * `playerId` every point looks missing and is written again on each sync.
 */
export const EXISTING_POINT_ATTRIBUTES = [
  "id",
  "gameId",
  "systemId",
  "playerId",
  "points",
  "differenceInLevel",
] as const;

@Injectable()
export class BelgiumFlandersPointsService {
  public async createRankingPointforGame(
    system: RankingSystem,
    game: Game,
    options?: {
      transaction?: Transaction;
      /**
       * The game's stored points for this system, loaded with
       * EXISTING_POINT_ATTRIBUTES. When given, only the points that are missing
       * or changed are written, so a game whose points did not change costs no
       * query (BAD-416, D3). Leave it out when they were not loaded.
       */
      existingPoints?: RankingPoint[];
    }
  ): Promise<RankingPoint[]> {
    const transaction = options?.transaction;

    const rankings: RankingPoint[] = [];
    // ignore these types
    if (game.winner === 0 || game.winner === 7 || game.winner === 6) {
      return [];
    }

    // ignore WO's
    if (
      game.status == GameStatus.WALKOVER ||
      ((game.set1Team1 ?? null) === null && (game.set1Team2 ?? null) === null)
    ) {
      return [];
    }

    const gamePlayesr = await this._getPlayersForGame(game, system, transaction);

    const player1Team1 = gamePlayesr.find(
      (player) => player.GamePlayerMembership.team === 1 && player.GamePlayerMembership.player === 1
    );
    const player2Team1 = gamePlayesr.find(
      (player) => player.GamePlayerMembership.team === 1 && player.GamePlayerMembership.player === 2
    );
    const player1Team2 = gamePlayesr.find(
      (player) => player.GamePlayerMembership.team === 2 && player.GamePlayerMembership.player === 1
    );
    const player2Team2 = gamePlayesr.find(
      (player) => player.GamePlayerMembership.team === 2 && player.GamePlayerMembership.player === 2
    );

    const {
      player1Team1Points,
      player2Team1Points,
      player1Team2Points,
      player2Team2Points,
      differenceInLevel,
    } = this._getPointsForGame(
      game,
      player1Team1,
      player1Team2,
      player2Team1,
      player2Team2,
      system
    );

    if (player1Team1 && player1Team1.id && player1Team1Points != null) {
      rankings.push(
        new RankingPoint({
          points: player1Team1Points,
          systemId: system.id,
          playerId: player1Team1.id,
          gameId: game.id,
          rankingDate: game.playedAt,
          differenceInLevel: player1Team1Points === 0 ? differenceInLevel : 0,
        })
      );
    }
    if (player1Team2 && player1Team2.id && player1Team2Points != null) {
      rankings.push(
        new RankingPoint({
          points: player1Team2Points,
          systemId: system.id,
          playerId: player1Team2.id,
          gameId: game.id,
          rankingDate: game.playedAt,
          differenceInLevel: player1Team2Points === 0 ? differenceInLevel : 0,
        })
      );
    }
    if (player2Team1 && player2Team1.id && player2Team1Points != null) {
      rankings.push(
        new RankingPoint({
          points: player2Team1Points,
          systemId: system.id,
          playerId: player2Team1.id,
          gameId: game.id,
          rankingDate: game.playedAt,
          differenceInLevel: player2Team1Points === 0 ? differenceInLevel : 0,
        })
      );
    }
    if (player2Team2 && player2Team2.id && player2Team2Points != null) {
      rankings.push(
        new RankingPoint({
          points: player2Team2Points,
          systemId: system.id,
          playerId: player2Team2.id,
          gameId: game.id,
          rankingDate: game.playedAt,
          differenceInLevel: player2Team2Points === 0 ? differenceInLevel : 0,
        })
      );
    }

    const existingPoints = options?.existingPoints;
    const changed = existingPoints
      ? rankings.filter((ranking) => {
          const stored = existingPoints.find((p) => p.playerId === ranking.playerId);
          return (
            !stored ||
            !sameValue(stored.points, ranking.points) ||
            !sameValue(stored.differenceInLevel, ranking.differenceInLevel)
          );
        })
      : rankings;
    await this._storePoints(changed, transaction);

    return rankings;
  }

  /**
   * Stores a game's points with one upsert on player, game and system
   * (BAD-417, E3). A point that exists gets the new points and difference in
   * level and keeps its date, as before; one that did not change is not
   * written. Raw SQL because bulkCreate's updateOnDuplicate cannot take a
   * condition.
   */
  private async _storePoints(rankings: RankingPoint[], transaction?: Transaction) {
    const sequelize = RankingPoint.sequelize;
    if (rankings.length === 0 || !sequelize) {
      return;
    }
    const generator = sequelize.getQueryInterface().queryGenerator as {
      quoteTable(table: unknown): string;
      quoteIdentifier(identifier: string): string;
    };
    const table = generator.quoteTable(RankingPoint.getTableName());
    const column = (attribute: string) =>
      generator.quoteIdentifier(
        RankingPoint.getAttributes()[attribute as keyof RankingPoint]?.field ?? attribute
      );
    const columns = [
      "id",
      "points",
      "systemId",
      "playerId",
      "gameId",
      "rankingDate",
      "differenceInLevel",
      "createdAt",
      "updatedAt",
    ];
    const now = new Date();
    const values = rankings.map((ranking) => {
      const record: Record<string, unknown> = {
        ...(ranking.get({ plain: true }) as Record<string, unknown>),
        createdAt: now,
        updatedAt: now,
      };
      return `(${columns.map((c) => sequelize.escape((record[c] ?? null) as string)).join(", ")})`;
    });
    const changed = ["points", "differenceInLevel"];

    await sequelize.query(
      `INSERT INTO ${table} (${columns.map(column).join(", ")}) VALUES ${values.join(", ")} ` +
        `ON CONFLICT (${column("playerId")}, ${column("gameId")}, ${column("systemId")}) DO UPDATE SET ` +
        [...changed, "updatedAt"].map((c) => `${column(c)} = EXCLUDED.${column(c)}`).join(", ") +
        ` WHERE ` +
        changed
          .map((c) => `${table}.${column(c)} IS DISTINCT FROM EXCLUDED.${column(c)}`)
          .join(" OR "),
      { transaction }
    );
  }

  private _getPointsForGame(
    game: Game,
    player1Team1: (Player & { GamePlayerMembership: GamePlayerMembership }) | undefined,
    player1Team2: (Player & { GamePlayerMembership: GamePlayerMembership }) | undefined,
    player2Team1: (Player & { GamePlayerMembership: GamePlayerMembership }) | undefined,
    player2Team2: (Player & { GamePlayerMembership: GamePlayerMembership }) | undefined,
    system: RankingSystem
  ) {
    const points = {
      player1Team1Points: null,
      player2Team1Points: null,
      player1Team2Points: null,
      player2Team2Points: null,
      differenceInLevel: 0,
    } as {
      player1Team1Points: number | null;
      player2Team1Points: number | null;
      player1Team2Points: number | null;
      player2Team2Points: number | null;
      differenceInLevel: number;
    };

    let levelP1T1 = system.amountOfLevels;
    let levelP2T1 = system.amountOfLevels;
    let levelP1T2 = system.amountOfLevels;
    let levelP2T2 = system.amountOfLevels;

    const rankingPlayer1Team1 = getRankingProtected(
      player1Team1?.rankingPlaces?.[0] ?? {
        single: player1Team1?.GamePlayerMembership.single,
        mix: player1Team1?.GamePlayerMembership.mix,
        double: player1Team1?.GamePlayerMembership.double,
      },
      system
    );
    const rankingPlayer2Team1 = getRankingProtected(
      player2Team1?.rankingPlaces?.[0] ?? {
        single: player2Team1?.GamePlayerMembership.single,
        mix: player2Team1?.GamePlayerMembership.mix,
        double: player2Team1?.GamePlayerMembership.double,
      },
      system
    );
    const rankingPlayer1Team2 = getRankingProtected(
      player1Team2?.rankingPlaces?.[0] ?? {
        single: player1Team2?.GamePlayerMembership.single,
        mix: player1Team2?.GamePlayerMembership.mix,
        double: player1Team2?.GamePlayerMembership.double,
      },
      system
    );
    const rankingPlayer2Team2 = getRankingProtected(
      player2Team2?.rankingPlaces?.[0] ?? {
        single: player2Team2?.GamePlayerMembership.single,
        mix: player2Team2?.GamePlayerMembership.mix,
        double: player2Team2?.GamePlayerMembership.double,
      },
      system
    );

    let pointsFrom: Ranking | undefined = undefined;

    switch (game.gameType) {
      case GameType.S:
        pointsFrom = "single";
        break;
      case GameType.D:
        pointsFrom = "double";
        break;
      case GameType.MX:
        pointsFrom = "mix";
        break;
    }

    if (pointsFrom === undefined) {
      throw new Error("No pointsFrom");
    }

    if (rankingPlayer1Team2) {
      levelP1T2 = parseInt(`${rankingPlayer1Team2[pointsFrom] ?? system.amountOfLevels}`, 10);
    }
    if (rankingPlayer2Team2) {
      levelP2T2 = parseInt(`${rankingPlayer2Team2[pointsFrom] ?? system.amountOfLevels}`, 10);
    }
    if (rankingPlayer1Team1) {
      levelP1T1 = parseInt(`${rankingPlayer1Team1[pointsFrom] ?? system.amountOfLevels}`, 10);
    }
    if (rankingPlayer2Team1) {
      levelP2T1 = parseInt(`${rankingPlayer2Team1[pointsFrom] ?? system.amountOfLevels}`, 10);
    }

    if (game.gameType === GameType.S) {
      if (game.winner === 1) {
        points.player1Team1Points = this._getWinningPoints(system, levelP1T2);
        points.player1Team2Points = 0;

        // Store the difference in levels
        points.differenceInLevel = levelP1T1 - levelP1T2;
      } else {
        // If you win against someone worse then you it doesn't count
        points.player1Team2Points = this._getWinningPoints(system, levelP1T1);
        points.player1Team1Points = 0;

        // Store the difference in levels
        points.differenceInLevel = levelP1T2 - levelP1T1;
      }
    } else if (game.winner === 1) {
      const wonPoints = Math.round(
        (this._getWinningPoints(system, levelP1T2) + this._getWinningPoints(system, levelP2T2)) / 2
      );
      points.player1Team1Points = wonPoints;
      points.player2Team1Points = wonPoints;
      points.player1Team2Points = 0;
      points.player2Team2Points = 0;

      // Store the difference in levels
      points.differenceInLevel = (levelP1T1 + levelP2T1 - (levelP1T2 + levelP2T2)) / 2;
    } else {
      const wonPoints = Math.round(
        (this._getWinningPoints(system, levelP1T1) + this._getWinningPoints(system, levelP2T1)) / 2
      );
      points.player1Team2Points = wonPoints;
      points.player2Team2Points = wonPoints;
      points.player1Team1Points = 0;
      points.player2Team1Points = 0;

      // Store the difference in levels
      points.differenceInLevel = (levelP1T2 + levelP2T2 - (levelP1T1 + levelP2T1)) / 2;
    }

    return points;
  }

  private _getWinningPoints(system: RankingSystem, level: number): number {
    const index = system.pointsWhenWinningAgainst.length - level;
    return Math.round(system.pointsWhenWinningAgainst[index]);
  }

  private _getPlayersForGame(game: Game, system: RankingSystem, transaction?: Transaction) {
    const hasAllItems = () => {
      const playerAmount = game.gameType === GameType.S ? 2 : 4;

      if (game.players?.length !== playerAmount) {
        return false;
      }

      return true;
    };

    if (hasAllItems()) {
      return game.players as (Player & {
        GamePlayerMembership: GamePlayerMembership;
      })[];
    }

    // paranoid: false: a deleted player keeps their real level in this game, so the points of
    // the other players do not change (BAD-475).
    return game.getPlayers({
      attributes: ["id", "gender"],
      paranoid: false,
      include: [
        {
          model: RankingPlace,
          attributes: ["single", "double", "mix", "rankingDate", "systemId"],
          required: false,
          where: {
            systemId: system.id,
            rankingDate: {
              [Op.lte]: game.playedAt,
            },
          },
          order: [["rankingDate", "DESC"]],
          limit: 1,
        },
      ],
      transaction,
    }) as Promise<(Player & { GamePlayerMembership: GamePlayerMembership })[]>;
  }
}
