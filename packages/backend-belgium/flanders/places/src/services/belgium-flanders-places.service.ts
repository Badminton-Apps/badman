import { Game, Player, RankingPlace, RankingPoint, RankingSystem } from "@badman/backend-database";
import { GameType, getRankingProtected } from "@badman/utils";
import { Injectable } from "@nestjs/common";
import moment from "moment";
import { Op, Transaction } from "sequelize";

@Injectable()
export class BelgiumFlandersPlacesService {
  public async newPlaceForPlayer(
    player: Player,
    system: RankingSystem,
    stop: Date,
    start: Date,
    options:
      | {
          updateRanking?: boolean | undefined;
          transaction?: Transaction | undefined;
        }
      | undefined
  ) {
    let lastRankings = await player.getRankingPlaces({
      where: {
        systemId: system.id,
        rankingDate: {
          [Op.lte]: stop,
        },
      },
      transaction: options?.transaction,
      order: [["rankingDate", "DESC"]],
      limit: 1,
    });

    if (lastRankings.length === 0) {
      const newRanking = new RankingPlace({
        systemId: system.id,
        playerId: player.id,
        gender: player.gender,
        single: system.amountOfLevels,
        double: system.amountOfLevels,
        mix: system.amountOfLevels,
      });
      lastRankings = [newRanking];
    }

    // Get last ranking (thecnically should be only one)
    const lastRanking = lastRankings[0];

    // All games the calculation needs, read once (BAD-417, E2): every game
    // type, from the start of the period or of the inactivity window,
    // whichever is earlier, newest first. _getNewPlace splits them.
    const inactivityStart = this._inactivityStart(system, stop);
    const games = await this._getGames(system, player, {
      start: inactivityStart && inactivityStart < start ? inactivityStart : start,
      stop,
      transaction: options?.transaction,
    });

    // Start creating the new one
    let newRanking = new RankingPlace({
      systemId: system.id,
      playerId: player.id,
      rankingDate: stop,
    });

    // Single
    const singlePromise = this._getNewPlace(system, player, {
      ...options,
      start,
      stop,
      lastRanking: lastRanking.single ?? system.amountOfLevels,
      lastRankingInactive: lastRanking.singleInactive ?? false,
      gameType: GameType.S,
      games,
    });

    // Mix
    const mixPromise = this._getNewPlace(system, player, {
      ...options,
      start,
      stop,
      lastRanking: lastRanking.mix ?? system.amountOfLevels,
      lastRankingInactive: lastRanking.mixInactive ?? false,
      gameType: GameType.MX,
      games,
    });

    // Double
    const doublePromise = this._getNewPlace(system, player, {
      ...options,
      start,
      stop,
      lastRanking: lastRanking.double ?? system.amountOfLevels,
      lastRankingInactive: lastRanking.doubleInactive ?? false,
      gameType: GameType.D,
      games,
    });

    const [single, mix, double] = await Promise.all([singlePromise, mixPromise, doublePromise]);

    newRanking.single = single.level;
    newRanking.singleInactive = single.inactive;
    newRanking.singlePoints = single.upgrade;
    newRanking.singlePointsDowngrade = single.downgrade;

    newRanking.double = double.level;
    newRanking.doubleInactive = double.inactive;
    newRanking.doublePoints = double.upgrade;
    newRanking.doublePointsDowngrade = double.downgrade;

    newRanking.mix = mix.level;
    newRanking.mixInactive = mix.inactive;
    newRanking.mixPoints = mix.upgrade;
    newRanking.mixPointsDowngrade = mix.downgrade;

    if (options?.updateRanking) {
      // Protections
      newRanking = getRankingProtected(newRanking, system);
      newRanking.updatePossible = true;
    } else {
      newRanking.updatePossible = false;
    }

    // Save the new ranking
    await newRanking.save({ transaction: options?.transaction });
  }

  private async _getNewPlace(
    system: RankingSystem,
    player: Player,
    options: {
      start?: Date;
      stop?: Date;
      gameType: GameType;
      updateRanking?: boolean;
      lastRanking: number;
      lastRankingInactive: boolean;
      transaction?: Transaction;
      /** The player's games of every type, newest first, covering the period and the inactivity window. */
      games: Game[];
    }
  ) {
    const { start, stop, lastRanking, lastRankingInactive, gameType, updateRanking } = options;

    // The same games the separate queries returned: this type, inside the
    // period (both ends included), newest first.
    const ofType = options.games.filter((g) => g.gameType === gameType);
    const games = ofType.filter((g) => isWithin(g, start, stop));
    const inactive = this._isInactive(system, games.length, ofType, stop);

    const { upgrade, downgrade } = this._calculatePoints(
      system,
      games?.map((g) => g.rankingPoints?.[0])?.filter((g) => g != undefined) ?? [],
      gameType
    );

    const result = {
      upgrade,
      downgrade,
      level: lastRanking,
      inactive,
    };

    if (updateRanking) {
      // Determin new level based on inactivity or not
      let level = this._findRanking(system, upgrade, downgrade, lastRanking);

      if (level > lastRanking) {
        // If you are marked as inactive
        if (inactive) {
          switch (system.inactiveBehavior) {
            case "freeze":
              level = lastRanking;
              break;
            case "decrease":
            default:
              level = lastRankingInactive ? lastRanking : lastRanking + 2;
              break;
          }
        }
        // if not inactive but not have enough points, you remain the same
        else if (games.length <= (system.gamesForInactivty ?? 0)) {
          level = lastRanking;
        }
      }

      result.level = level;
      result.inactive = inactive;
    }

    return result;
  }

  private async _getGames(
    system: RankingSystem,
    player: Player,
    options: {
      transaction?: Transaction;
      start?: Date;
      stop?: Date;
      gameType?: GameType;
    }
  ) {
    const { transaction } = options ?? {};

    const where: { [key: string]: unknown } = {};

    if (options.start && options.stop) {
      where["playedAt"] = {
        [Op.between]: [options.start?.toISOString(), options.stop?.toISOString()],
      };
    } else if (options.start) {
      where["playedAt"] = {
        [Op.gte]: options.start?.toISOString(),
      };
    } else if (options.stop) {
      where["playedAt"] = {
        [Op.lte]: options.stop?.toISOString(),
      };
    }

    if (options.gameType) {
      where["gameType"] = options.gameType;
    }

    return await player.getGames({
      attributes: ["id", "playedAt", "gameType"],
      where,
      include: [
        {
          attributes: ["id", "points", "differenceInLevel"],
          required: true,
          model: RankingPoint,
          where: {
            playerId: player.id,
            systemId: system.id,
          },
        },
      ],
      // Games of one encounter share playedAt; without a tiebreaker their
      // order, and so which of them fall within latestXGamesToUse, depended
      // on the query plan (BAD-417, E2).
      order: [
        ["playedAt", "DESC"],
        ["id", "DESC"],
      ],
      transaction,
    });
  }

  /** The start of the window that decides inactivity, or undefined when the system has none. */
  private _inactivityStart(system: RankingSystem, stop: Date): Date | undefined {
    if (!system.inactivityAmount || !system.inactivityUnit || !system.gamesForInactivty) {
      return undefined;
    }
    return moment(stop).subtract(system.inactivityAmount, system.inactivityUnit).toDate();
  }

  private _isInactive(
    system: RankingSystem,
    gamesAmount: number,
    gamesOfType: Game[],
    stop?: Date
  ): boolean {
    const inactivityStart = stop ? this._inactivityStart(system, stop) : undefined;
    if (!inactivityStart || gamesAmount > (system.gamesForInactivty ?? 0)) {
      return false;
    }
    const allGames = gamesOfType.filter((g) => isWithin(g, inactivityStart, stop));
    return allGames.length <= (system.gamesForInactivty ?? 0);
  }

  private _calculatePoints(system: RankingSystem, points: RankingPoint[], gameType: GameType) {
    if (!points.length) {
      return {
        upgrade: 0,
        downgrade: 0,
      };
    }

    const propDowngrade =
      gameType === GameType.S
        ? "differenceForDowngradeSingle"
        : gameType === GameType.D
          ? "differenceForDowngradeDouble"
          : "differenceForDowngradeMix";

    const propUpgrade =
      gameType === GameType.S
        ? "differenceForUpgradeSingle"
        : gameType === GameType.D
          ? "differenceForUpgradeDouble"
          : "differenceForUpgradeMix";

    // difference is a negative number when layers are higher
    let pointsForUpgrade = points.filter(
      (x) => (x.differenceInLevel ?? 0) >= (system[propUpgrade] ?? 0) * -1
    );

    // Filter out when there is a limit to use
    if (system.latestXGamesToUse) {
      pointsForUpgrade = pointsForUpgrade
        // Take last x amount
        .slice(0, system.latestXGamesToUse);
    }

    const pointsUpgrade = this._findPointsAverage(
      pointsForUpgrade,
      system.minNumberOfGamesUsedForUpgrade
    );

    // difference is a negative number when layers are higher
    let pointsForDowngrade = points.filter(
      (x) => (x.differenceInLevel ?? 0) >= (system[propDowngrade] ?? 0) * -1
    );

    // Filter out when there is a limit to use
    if (system.latestXGamesToUse) {
      pointsForDowngrade = pointsForDowngrade
        // Take last x amount
        .slice(0, system.latestXGamesToUse);
    }

    const pointsDowngrade = this._findPointsAverage(
      pointsForDowngrade,
      system.minNumberOfGamesUsedForDowngrade
    );

    return {
      upgrade: pointsUpgrade,
      downgrade: pointsDowngrade,
    };
  }

  private _findPointsAverage(rankingPoints: RankingPoint[], limitMinGames?: number) {
    const avgPoints = rankingPoints.map((x) => x.points).filter((x) => x === 0) as number[];
    const wonPoints = rankingPoints
      .filter((x) => (x.points ?? 0) > 0)
      .sort((a, b) => (b.points ?? 0) - (a.points ?? 0));
    let avg = 0;

    wonPoints.forEach((element) => {
      // add new point
      avgPoints.push(element.points ?? 0);
      const sum = avgPoints.reduce((a, b) => (a ?? 0) + (b ?? 0), 0) ?? 0;
      const gamesToUse = limitMinGames
        ? avgPoints.length < limitMinGames
          ? limitMinGames
          : avgPoints.length
        : avgPoints.length;

      const newAvg = sum / gamesToUse;
      // if the average is lower then previous stop counting
      if (newAvg > avg) {
        avg = newAvg;
      }
    });

    return Math.round(avg);
  }

  private _findRanking(
    system: RankingSystem,
    pointsUpgrade: number,
    pointsDowngrade: number,
    currentLevel: number
  ): number {
    let topLevelByUpgradePoints = 1;
    let bottomLevelByDowngradePoints = system.amountOfLevels;

    // Check if can go up,
    // we start at our current level and go down in number (so higher rankings)
    for (let estimatedUpLevel = currentLevel; estimatedUpLevel >= 1; estimatedUpLevel--) {
      const pointsNeededForNextLevel =
        system.pointsToGoUp[system.pointsToGoUp.length + 1 - estimatedUpLevel];
      if (pointsNeededForNextLevel > pointsUpgrade) {
        topLevelByUpgradePoints = estimatedUpLevel;
        break;
      }
    }

    const upgrade = currentLevel - topLevelByUpgradePoints;
    if (upgrade > 0) {
      // You can only go up one level at a time
      if (system.maxLevelUpPerChange && upgrade > system.maxLevelUpPerChange) {
        return currentLevel - system.maxLevelUpPerChange;
      } else {
        return topLevelByUpgradePoints;
      }
    }

    // if topLevel was lower then current level, this means we can go down
    for (
      let estimatedDownLevel = currentLevel;
      estimatedDownLevel < system.amountOfLevels;
      estimatedDownLevel++
    ) {
      const pointsNeededForPreviousLevel =
        system.pointsToGoDown[system.pointsToGoDown.length - estimatedDownLevel];
      if (pointsNeededForPreviousLevel < pointsDowngrade) {
        bottomLevelByDowngradePoints = estimatedDownLevel;
        break;
      }
    }

    const decrease = bottomLevelByDowngradePoints - currentLevel;
    if (system.maxLevelDownPerChange && decrease > system.maxLevelDownPerChange) {
      return currentLevel + system.maxLevelDownPerChange;
    } else {
      return bottomLevelByDowngradePoints;
    }
  }
}

/** Whether a game was played between start and stop, both included, like SQL BETWEEN. */
function isWithin(game: Game, start?: Date, stop?: Date): boolean {
  const playedAt = game.playedAt ? new Date(game.playedAt).getTime() : NaN;
  if (Number.isNaN(playedAt)) {
    return false;
  }
  return (!start || playedAt >= start.getTime()) && (!stop || playedAt <= stop.getTime());
}
