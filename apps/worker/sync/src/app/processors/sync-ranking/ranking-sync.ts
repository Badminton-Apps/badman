import {
  Player,
  RankingLastPlace,
  RankingPlace,
  RankingSystem,
  activeFirst,
  logStillDeleted,
  restoreForSync,
} from "@badman/backend-database";
import { jobOptions, Sync } from "@badman/backend-queue";
import { VisualService } from "@badman/backend-visual";
import { RankingSystems, Ranking, Gender } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Queue } from "bull";

import { subWeeks, format, isAfter, isBefore } from "date-fns";
import { Op, Transaction, Sequelize } from "sequelize";
import {
  evaluationMonths,
  isPublicationUsedForUpdate,
  parsePublicationDate,
} from "./ranking-utils";
import { ProcessStep, Processor } from "../../processing";
import { correctWrongPlayers, ensureDefaultRanking } from "../../utils";

export interface RankingSyncArgs {
  transaction: Transaction;
  start?: Date;
  stop?: Date;
  // Logs every ranking level written for these federation memberIds, to follow a re-sync.
  traceMemberIds?: string[];
}

interface RankingStepData {
  visualCode: string;
  system: RankingSystem;
  startDate: Date;
  stopDate?: Date;
}

interface PublicationStepData {
  visiblePublications: VisualPublication[];
  hiddenPublications?: Date[];
}

interface CategoriesStepData {
  code: string;
  name: string;
}

export class RankingSyncer {
  private readonly logger = new Logger(RankingSyncer.name);

  public readonly processor: Processor;
  readonly fuckedDatesGoods = ["2021-09-12T22:00:00.000Z"];
  readonly fuckedDatesBads = ["2021-09-05T22:00:00.000Z"];

  readonly STEP_RANKING = "ranking";
  readonly STEP_CATEGORIES = "categories";
  readonly STEP_PUBLICATIONS = "publications";
  readonly STEP_POINTS = "points";
  readonly STEP_INACTIVE = "inactive";
  readonly STEP_REMOVED = "removed";
  readonly STEP_QUEUE = "queue";

  constructor(
    private readonly _visualService: VisualService,
    private readonly rankingQ: Queue,
    private readonly _sequelize: Sequelize
  ) {
    this.processor = new Processor(undefined, { logger: this.logger });

    this.processor.addStep(this.getRankings());
    this.processor.addStep(this.getCategories());
    this.processor.addStep(this.getPublications());
    // Points processing is now handled separately with individual transactions
    this.processor.addStep(this.removeInvisiblePublications());
  }

  async process(args: RankingSyncArgs) {
    // Process initial steps with main transaction using original processor
    await this.processor.process({ ...args });

    // Process points step with separate transactions per publication
    await this.processPointsWithSeparateTransactions(args);
  }

  protected getRankings(): ProcessStep<RankingStepData> {
    // (args: {    transaction: Transaction;    start: Date;}) => Promise<{ stop: boolean; system: RankingSystem | null; visualCode: any; start: Date; }>'
    // (args?: unknown)                                        => Promise<{ stop: boolean; system: RankingSystem | null; visualCode: any; start: Date; }>'

    return new ProcessStep(
      this.STEP_RANKING,
      async (args?: { transaction?: Transaction; start?: Date; stop?: Date }) => {
        const rankingDetail = await this._visualService.getRanking(false);

        const system = await RankingSystem.findOne({
          where: {
            name: rankingDetail[0].Name,
            rankingSystem: RankingSystems.VISUAL,
          },
          transaction: args?.transaction ?? undefined,
        });

        // Default sync 1 week
        const startDate = args?.start ? new Date(args.start) : subWeeks(new Date(), 1);

        // Default sync 1 week
        const stop = args?.stop ? new Date(args.stop) : undefined;

        return {
          stop: system == null,
          system,
          visualCode: rankingDetail[0].Code,
          startDate: startDate,
          stopDate: stop,
        };
      }
    ) as ProcessStep<RankingStepData>;
  }

  protected getCategories(): ProcessStep<CategoriesStepData[]> {
    return new ProcessStep(this.STEP_CATEGORIES, async () => {
      const ranking: { visualCode: string; system: RankingSystem } | undefined =
        this.processor.getData<RankingStepData>(this.STEP_RANKING);

      if (!ranking?.visualCode) {
        throw new Error("No ranking found");
      }

      const categories = await this._visualService.getCategories(ranking.visualCode);

      return categories?.map((c) => {
        return {
          code: c.Code,
          name: c.Name,
        };
      }) as CategoriesStepData[];
    });
  }

  protected getPublications() {
    return new ProcessStep(this.STEP_PUBLICATIONS, async (args: { transaction: Transaction }) => {
      const ranking = this.processor.getData<RankingStepData>(this.STEP_RANKING);

      if (!ranking?.visualCode) {
        throw new Error("No ranking found");
      }

      const publications = await this._visualService.getPublications(ranking.visualCode, false);
      // Evaluations every month since 2024 (C700 art. 713.1; BAD-406).
      const updateMonths = evaluationMonths({
        amount: ranking.system.updateIntervalAmount,
        unit: ranking.system.updateIntervalUnit,
      });

      const pubs: VisualPublication[] = (publications ?? [])
        .filter((publication) => publication.Visible)
        .flatMap((publication): VisualPublication[] => {
          const pubDate = parsePublicationDate(publication.PublicationDate);
          if (!pubDate) {
            this.logger.warn(
              `Skipping publication ${publication.Code} (${publication.Name}): unparseable PublicationDate=${String(publication.PublicationDate)}`
            );
            return [];
          }
          const canUpdate = isPublicationUsedForUpdate(
            pubDate,
            updateMonths,
            this.fuckedDatesGoods,
            this.fuckedDatesBads
          );

          return [
            {
              usedForUpdate: canUpdate,
              code: publication.Code,
              name: publication.Name,
              year: publication.Year,
              week: publication.Week,
              publicationDate: publication.PublicationDate,
              visible: publication.Visible,
              date: pubDate,
            },
          ];
        })
        .sort((a, b) => a.date.getTime() - b.date.getTime());

      // get latest publication
      const last = pubs?.at(-1);
      if (last) {
        // store the latest publication in the calculationLastUpdate
        ranking.system.calculationLastUpdate = last.date;
      }

      const lastUpdate = pubs?.filter((r) => r.usedForUpdate)?.at(-1);
      if (lastUpdate) {
        // store the latest publication in the calculationLastUpdate
        ranking.system.updateLastUpdate = lastUpdate.date;
      }

      if (last || lastUpdate) {
        await ranking.system.save({ transaction: args.transaction });
      }

      return {
        visiblePublications: pubs,
        hiddenPublications: (publications ?? [])
          .filter((publication) => !publication.Visible)
          .flatMap((publication): Date[] => {
            const pubDate = parsePublicationDate(publication.PublicationDate);
            if (!pubDate) {
              this.logger.warn(
                `Skipping hidden publication ${publication.Code} (${publication.Name}): unparseable PublicationDate=${String(publication.PublicationDate)}`
              );
              return [];
            }
            return [pubDate];
          }),
      };
    });
  }

  protected removeInvisiblePublications(): ProcessStep {
    return new ProcessStep(this.STEP_REMOVED, async (args: { transaction: Transaction }) => {
      try {
        const { hiddenPublications } =
          this.processor.getData<PublicationStepData>(this.STEP_PUBLICATIONS) ?? {};

        if (hiddenPublications == null) {
          return;
        }

        const { visualCode, system } =
          this.processor.getData<RankingStepData>(this.STEP_RANKING) ?? {};

        if (!visualCode) {
          throw new Error("No ranking found");
        }

        for (const publication of hiddenPublications) {
          const points = await RankingPlace.count({
            where: {
              rankingDate: publication,
              systemId: system?.id,
            },
            transaction: args.transaction,
          });

          if (points > 0) {
            this.logger.log(
              `Removing points for ${publication.toLocaleString()} because it is not visible anymore`
            );
            await RankingPlace.destroy({
              where: {
                rankingDate: publication,
                systemId: system?.id,
              },
              transaction: args.transaction,
            });
          }
        }
      } catch (e) {
        this.logger.error("Error", e);
        throw e;
      }
    });
  }

  private async processPointsWithSeparateTransactions(args: RankingSyncArgs) {
    const traceMemberIds = new Set(args.traceMemberIds ?? []);
    const ranking = this.processor.getData<RankingStepData>(this.STEP_RANKING);
    const { visiblePublications } =
      this.processor.getData<PublicationStepData>(this.STEP_PUBLICATIONS) ?? {};
    const categories = this.processor.getData<CategoriesStepData[]>(this.STEP_CATEGORIES);

    if (!ranking?.visualCode) {
      throw new Error("No ranking found");
    }

    // Process publications in smaller batches to prevent memory issues
    const publicationsToProcess = (visiblePublications || []).filter(
      (publication) =>
        isAfter(publication.date, ranking.startDate) &&
        (!ranking.stopDate || isBefore(publication.date, ranking.stopDate))
    );

    const totalPublications = publicationsToProcess.length;
    const runStart = Date.now();
    this.logger.log(`Processing ${totalPublications} publications with separate transactions`);

    for (const [index, publication] of publicationsToProcess.entries()) {
      // Create a separate transaction for each publication
      const publicationTransaction = await this._sequelize.transaction();
      const pubStart = Date.now();

      try {
        const progressPct = Math.round(((index + 1) / totalPublications) * 100);
        this.logger.log(
          `[${index + 1}/${totalPublications}] (${progressPct}%) Processing publication ${publication.name} (${format(publication.date, "yyyy-MM-dd")})${publication.usedForUpdate ? " — UPDATE" : ""}`
        );

        // Process this single publication with its own transaction
        const pubStats = await this.processSinglePublication(
          publication,
          categories ?? [],
          ranking,
          publicationTransaction,
          traceMemberIds
        );

        // Commit the transaction for this publication
        await publicationTransaction.commit();
        const pubElapsedS = ((Date.now() - pubStart) / 1000).toFixed(1);
        const runElapsedS = ((Date.now() - runStart) / 1000).toFixed(1);
        this.logger.log(
          `[${index + 1}/${totalPublications}] Done in ${pubElapsedS}s — ${pubStats.places} places, ${pubStats.newPlayers} new players (run total ${runElapsedS}s)`
        );

        // Force garbage collection after each publication
        if (global.gc) {
          global.gc();
        }

        // Add delay between publications to allow memory cleanup
        await new Promise((resolve) => setTimeout(resolve, 2000)); // Increased delay
      } catch (error) {
        this.logger.error(`Failed to process publication ${publication.name}:`, error);
        await publicationTransaction.rollback();
        throw error;
      }
    }
  }

  private async processSinglePublication(
    publication: VisualPublication,
    categories: CategoriesStepData[],
    ranking: RankingStepData,
    transaction: Transaction,
    traceMemberIds: ReadonlySet<string>
  ): Promise<{ places: number; newPlayers: number }> {
    const rankingPlaces = new Map<string, RankingPlace>();
    const newPlayers = new Map<string, Player>();

    // Process categories sequentially to manage memory better
    const categoryConfigs = [
      { name: "HE/SM", type: "single", gender: "M", description: "Men's Singles" },
      { name: "DE/SD", type: "single", gender: "F", description: "Women's Singles" },
      { name: "HD/DM", type: "double", gender: "M", description: "Men's Doubles" },
      { name: "DD", type: "double", gender: "F", description: "Women's Doubles" },
      { name: "GD H/DX M", type: "mix", gender: "M", description: "Mixed Doubles (Men)" },
      { name: "GD D/DX D", type: "mix", gender: "F", description: "Mixed Doubles (Women)" },
    ];

    // Precompute category map for O(1) lookups instead of O(n) find() calls
    const categoryMap = new Map<string, string>(
      (categories || []).map((category) => [category.name, category.code])
    );

    const pointsForCategory = async (
      publication: VisualPublication,
      category: string | null,
      places: Map<string, RankingPlace>,
      newPlayers: Map<string, Player>,
      type: Ranking,
      gender: Gender
    ) => {
      if (!category) {
        this.logger.error(`No category defined?`);
        return;
      }

      const rankingPoints = await this._visualService.getPoints(
        ranking.visualCode,
        publication.code,
        category,
        false // Don't use cache to get fresh data
      );

      // The federation memberId is what tells persons apart, so it is never remapped here.
      const memberIds = rankingPoints?.map((points) => `${points.Player1.MemberID}`);

      this.logger.debug(
        `Getting ${memberIds?.length} players for ${publication.name} ${type} ${gender}`
      );

      // Deleted players too: a player the federation still ranks is restored, not created
      // again (BAD-475). Active players come first, so they win the member id below.
      const players = await Player.findAll({
        attributes: ["id", "memberId", "deletedAt", "deletedById"],
        paranoid: false,
        where: {
          memberId: {
            [Op.in]: memberIds,
          },
        },
        include: [
          {
            required: false,
            model: RankingLastPlace,
            where: {
              systemId: ranking.system.id,
            },
            attributes: ["id", "systemId", "single", "double", "mix"],
          },
        ],
        transaction,
      });

      // Look players up by member id instead of searching the list per row
      // (BAD-417, E4). The first player with a member id wins, as with find.
      const playersByMemberId = new Map<string, Player>();
      for (const player of activeFirst(players)) {
        if (player.memberId && !playersByMemberId.has(player.memberId)) {
          playersByMemberId.set(player.memberId, player);
        }
      }
      logStillDeleted(
        this.logger,
        "Player",
        await restoreForSync("Player", [...playersByMemberId.values()], transaction)
      );

      for (const points of rankingPoints ?? []) {
        const memberId = `${points.Player1.MemberID}`;
        let foundPlayer = playersByMemberId.get(memberId);

        if (!memberId) {
          this.logger.error(
            `No memberId found for ${points.Player1.Name} ${points.Player1.MemberID}`
          );
          continue;
        }

        if (foundPlayer == null) {
          foundPlayer = newPlayers.get(memberId);
        }

        if (foundPlayer == null) {
          this.logger.log("New player");
          const [firstName, ...lastName] = points.Player1.Name.split(" ").filter(Boolean);

          foundPlayer = new Player({
            ...correctWrongPlayers({
              memberId,
              firstName,
              lastName: lastName.join(" "),
              gender,
            }),
            memberId,
          });

          if (!foundPlayer.memberId) {
            this.logger.error(
              `No memberId found for ${points.Player1.Name} ${points.Player1.MemberID}`
            );
            continue;
          }

          newPlayers.set(foundPlayer.memberId, foundPlayer);
        }

        if (!foundPlayer.id) {
          this.logger.error(`No id found for ${points.Player1.Name} ${points.Player1.MemberID}`);
          continue;
        }

        if (traceMemberIds.has(memberId)) {
          this.logger.log(
            `[trace] ${publication.name} ${type} ${gender}: memberId ${memberId} -> player ${foundPlayer.id}, level ${points.Level} (${points.Totalpoints} points, rank ${points.Rank})`
          );
        }

        // Check if other publication has create the ranking place
        if (places.has(foundPlayer.id)) {
          const place = places.get(foundPlayer.id);
          if (place == null) {
            this.logger.error(`No place found for player ${foundPlayer.id}`);
            continue;
          }
          place[type] = points.Level;
          place[`${type}Points`] = points.Totalpoints;
          place[`${type}Rank`] = points.Rank;
        } else {
          const place = new RankingPlace({
            updatePossible: publication.usedForUpdate,
            playerId: foundPlayer.id,
            rankingDate: publication.date,
            [type]: points.Level,
            [`${type}Points`]: points.Totalpoints,
            [`${type}Rank`]: points.Rank,
            systemId: ranking.system.id,
            gender,
          });

          places.set(foundPlayer.id, place);
        }
      }
    };

    for (const config of categoryConfigs) {
      this.logger.debug(`Getting ${config.description} for ${publication.date.toLocaleString()}`);
      await pointsForCategory(
        publication,
        categoryMap.get(config.name) ?? null,
        rankingPlaces,
        newPlayers,
        config.type as Ranking,
        config.gender as Gender
      );

      // Small delay between categories to allow memory cleanup
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    // Create new players first
    const newPlayerCount = newPlayers.size;
    if (newPlayerCount > 0) {
      this.logger.log(`Creating ${newPlayerCount} new players`);
      const newPlayersMap = Array.from(newPlayers).map(([, player]) => player.toJSON());
      await Player.bulkCreate(newPlayersMap, {
        ignoreDuplicates: true,
        transaction,
        returning: false,
      });

      // Safety net: ensure every new player has at least a default 12-12-12 ranking.
      // The RankingPlace bulk-create below will overwrite with real levels via the
      // AfterBulkCreate hook, so this is a no-op for players with real rankings.
      for (const [, player] of newPlayers) {
        await ensureDefaultRanking(player, { transaction, systemId: ranking.system.id });
      }
    }

    // Process ranking places in very small chunks
    const instances = Array.from(rankingPlaces).map(([, place]) => place.toJSON());
    const placeCount = instances.length;
    const chunkSize = 500; // Ultra small chunks to prevent lock exhaustion
    const totalChunks = Math.ceil(placeCount / chunkSize);
    this.logger.log(`Creating/updating ${placeCount} ranking places in ${totalChunks} chunks`);

    for (let i = 0; i < instances.length; i += chunkSize) {
      const chunk = instances.slice(i, i + chunkSize);
      const chunkNum = Math.floor(i / chunkSize) + 1;

      // Only log every 5th chunk (or first/last) to avoid noise on big publications
      if (chunkNum === 1 || chunkNum === totalChunks || chunkNum % 5 === 0) {
        this.logger.log(`  chunk ${chunkNum}/${totalChunks} (${chunk.length} records)`);
      }

      await RankingPlace.bulkCreate(chunk, {
        updateOnDuplicate: [
          "updatePossible",
          "single",
          "singlePoints",
          "singleRank",
          "double",
          "doublePoints",
          "doubleRank",
          "mix",
          "mixPoints",
          "mixRank",
        ],
        transaction,
        returning: false,
      });

      // Longer delay between batches to prevent lock exhaustion
      if (i + chunkSize < instances.length) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }

    // Clear memory immediately
    rankingPlaces.clear();
    newPlayers.clear();

    return { places: placeCount, newPlayers: newPlayerCount };
  }

  protected queueMissingRankingPlayers(): ProcessStep {
    return new ProcessStep(this.STEP_QUEUE, async (args: { transaction: Transaction }) => {
      const { system } = this.processor.getData<RankingStepData>(this.STEP_RANKING) ?? {};

      const { visiblePublications } =
        this.processor.getData<PublicationStepData>(this.STEP_PUBLICATIONS) ?? {};

      // For now we only check if it's the last update

      const lastPublication = [...(visiblePublications || [])].sort(
        (a, b) => b.date.valueOf() - a.date.valueOf()
      )?.[0];

      if (lastPublication == null) {
        return;
      }

      // find any ranking place where single, double or mix is null
      const playersWithMissingRankings = await RankingPlace.findAll({
        where: {
          rankingDate: lastPublication.date,
          systemId: system?.id,
          [Op.or]: [{ single: null }, { double: null }, { mix: null }],
          transaction: args.transaction,
        },
      });

      if (playersWithMissingRankings.length > 0) {
        this.logger.log(
          `Queueing ${playersWithMissingRankings.length} players for ranking creation`
        );

        // Queue them for a ranking check on low priority, in one round trip, and wait for the
        // queue to accept them so a Redis error fails this step (spec 041, FR-034).
        await this.rankingQ.addBulk(
          playersWithMissingRankings.map((player) => ({
            name: Sync.CheckRanking,
            data: { playerId: player.id },
            opts: jobOptions(Sync.CheckRanking, { priority: 9999 }),
          }))
        );
      }
    });
  }
}

interface VisualPublication {
  usedForUpdate: boolean;
  code: string;
  name: string;
  year: string;
  week: string;
  publicationDate: string;
  visible: boolean;
  date: Date;
}
