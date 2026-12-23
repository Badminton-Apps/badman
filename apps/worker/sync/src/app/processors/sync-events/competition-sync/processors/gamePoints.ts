import {
  EncounterCompetition,
  EventCompetition,
  Game,
  Player,
  RankingPoint,
  RankingSystem,
} from "@badman/backend-database";

import {
  EXISTING_POINT_ATTRIBUTES,
  PointsService,
  StartVisualRankingDate,
} from "@badman/backend-ranking";
import { Logger } from "@nestjs/common";
import { Op } from "sequelize";
import { StepOptions, StepProcessor } from "../../../../processing";
import { runParallel } from "@badman/utils";

export class CompetitionSyncPointProcessor extends StepProcessor {
  public event?: EventCompetition;

  constructor(
    private pointService: PointsService,
    options?: StepOptions
  ) {
    if (!options) {
      options = {};
    }
    options.logger = options.logger || new Logger(CompetitionSyncPointProcessor.name);
    super(options);
  }

  public async process(): Promise<void> {
    const subEvents =
      (await this.event?.getSubEventCompetitions({
        transaction: this.transaction,
      })) ?? [];
    let totalGames = 0;

    for (const subEvent of subEvents) {
      const index = subEvents.indexOf(subEvent);
      const progress = (index / subEvents.length) * 100;
      this.logger.debug(`Syncing points for ${subEvent.name} (${progress.toFixed(2)}%)`);

      const groups = await subEvent.getRankingGroups({
        include: [{ model: RankingSystem }],
        transaction: this.transaction,
      });

      for (const group of groups) {
        for (const rankingSystem of group.rankingSystems ?? []) {
          const encounterIds = (
            await subEvent.getDrawCompetitions({
              attributes: ["id"],
              include: [{ model: EncounterCompetition, attributes: ["id"] }],
              transaction: this.transaction,
            })
          )
            .map((s) => s.encounterCompetitions)
            .map((encounter) => encounter?.map((e) => e.id))
            .flat();

          if (!encounterIds || encounterIds.length == 0) {
            continue;
          }

          const games = await Game.findAll({
            attributes: ["id", "winner", "set1Team1", "set2Team2", "playedAt", "gameType"],
            where: {
              linkId: {
                [Op.in]: encounterIds,
              },
              playedAt: {
                [Op.gte]: StartVisualRankingDate,
              },
            },
            include: [
              {
                // Everything createRankingPointforGame compares, so it does not
                // read the points of every game again (BAD-416, D3).
                model: RankingPoint,
                attributes: [...EXISTING_POINT_ATTRIBUTES],
                required: false,
                where: { systemId: rankingSystem.id },
              },
              {
                // Deleted players too, like the points worker, so a game's points do not
                // change between a sync run and a recalculation (BAD-475).
                model: Player,
                attributes: ["id"],
                paranoid: false,
              },
            ],
            transaction: this.transaction,
          });

          await runParallel(
            games?.map(
              (game) => () =>
                this.pointService.createRankingPointforGame(rankingSystem, game, {
                  transaction: this.transaction,
                  // undefined when not loaded: the service then reads them itself
                  existingPoints: game.rankingPoints,
                })
            ) ?? []
          );

          totalGames += games.length;
        }
      }
    }
    this.logger.debug(`${totalGames} games found`);
  }
}
