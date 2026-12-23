import { EncounterListLoaderService, isPlainFilter } from "../../loaders";
import {
  Authorize,
  globalClaim,
  holds,
  LoggedIn,
  Permission,
  Public,
  User,
} from "@badman/backend-authorization";
import {
  DrawTournament,
  EncounterCompetition,
  Game,
  GameNewInput,
  GameNewInputPlayers,
  GamePlayerMembership,
  GamePlayerMembershipType,
  GameUpdateInput,
  Player,
  RankingLastPlace,
  RankingPoint,
  RankingSystem,
} from "@badman/backend-database";
import { Sync, SyncQueue, jobOptions } from "@badman/backend-queue";
import { RankingSystemService } from "@badman/backend-ranking";
import { GameLinkType, getRankingProtected } from "@badman/utils";
import { InjectQueue } from "@nestjs/bull";
import { Logger, NotFoundException } from "@nestjs/common";
import { Args, ID, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { Queue } from "bull";
import { Op } from "sequelize";
import { GraphQLError } from "graphql";
import { ErrorCode, ListArgs } from "../../utils";
import {
  assertEncounterNotFinished,
  assertResultEditWindowOpen,
} from "../event/competition/result-edit-window";
import {
  canSeeSide,
  filtersOnGamePlayers,
  getGameLineupAccess,
} from "../event/competition/lineup-visibility";
import { awaitsResultPush, requestResultPush } from "../event/competition/result-push";
import { assertValidGameScore } from "./game-score";

import { Sequelize } from "sequelize-typescript";

@Resolver(() => Game)
export class GamesResolver {
  private readonly logger = new Logger(GamesResolver.name);
  constructor(
    private _sequelize: Sequelize,
    private readonly rankingSystemService: RankingSystemService,
    @InjectQueue(SyncQueue) private readonly _syncQueue: Queue,
    private readonly encounterLoader: EncounterListLoaderService
  ) {}

  @Public()
  @Query(() => Game)
  async game(@Args("id", { type: () => ID }) id: string): Promise<Game> {
    const game = await Game.findByPk(id);

    if (!game) {
      throw new NotFoundException(id);
    }
    return game;
  }

  @Public()
  @Query(() => [Game])
  async games(@User() user: Player, @Args() listArgs: ListArgs): Promise<Game[]> {
    const options = ListArgs.toFindOptions(listArgs);
    const games = await Game.findAll({
      subQuery: false,
      include: [
        {
          model: EncounterCompetition,
          as: "competition",
        },
        {
          model: Player,
          as: "players",
          paranoid: false,
        },
      ],
      ...options,
    });
    if (!filtersOnGamePlayers(options.where, "players")) {
      return games;
    }

    // A filter on players must not find a game through a line-up the caller may not see.
    const visible = await Promise.all(
      games.map(async (game) => {
        const access = await getGameLineupAccess(user, game);
        return (game.players ?? []).every((player) =>
          canSeeSide(
            access,
            (player as Player & { GamePlayerMembership?: GamePlayerMembership })
              .GamePlayerMembership?.team
          )
        );
      })
    );
    return games.filter((_, index) => visible[index]);
  }

  @Public()
  @ResolveField(() => [RankingPoint])
  async rankingPoints(@Parent() game: Game, @Args() listArgs: ListArgs): Promise<RankingPoint[]> {
    // Batched per request without order or paging, also with a plain filter
    // such as { systemId } (BAD-415); anything else keeps the per-game query.
    const options = ListArgs.toFindOptions(listArgs);
    const where = options.where ?? {};
    if (
      !listArgs?.order?.length &&
      listArgs?.take == null &&
      !listArgs?.skip &&
      isPlainFilter(where)
    ) {
      return this.encounterLoader.rankingPoints(game.id, where);
    }
    return game.getRankingPoints(options);
  }

  @Public()
  @ResolveField(() => EncounterCompetition)
  async competition(@Parent() game: Game): Promise<EncounterCompetition | null> {
    if (game.linkType == GameLinkType.COMPETITION) {
      return game.getCompetition();
    }
    return null;
  }

  @Public()
  @ResolveField(() => DrawTournament)
  async tournament(@Parent() game: Game): Promise<DrawTournament | null> {
    if (game.linkType == GameLinkType.TOURNAMENT) {
      return game.getTournament();
    }

    return null;
  }

  @Public()
  @ResolveField(() => [GamePlayerMembershipType])
  async players(
    @User() user: Player,
    @Parent() game: Game
  ): Promise<(Player & GamePlayerMembership)[]> {
    // Until a game has a result its players are the teams' line-up: only for who may see it.
    const access = await getGameLineupAccess(user, game);
    if (!access.home && !access.away) {
      return [];
    }

    // Batched per request (BAD-415); the same rows game.getPlayers() returned.
    const players = (await this.encounterLoader.gamePlayers(game.id)).filter(({ membership }) =>
      canSeeSide(access, membership.team)
    );

    // check if any single, double or mixed is null
    const hasNull = players.some(
      ({ membership }) =>
        membership.single == null || membership.double == null || membership.mix == null
    );

    let system: RankingSystem | null = null;
    if (hasNull) {
      system = await this.rankingSystemService.getPrimary();
    }

    return players.map(({ player, membership }) => {
      if (hasNull) {
        if (!system) {
          throw new NotFoundException("No primary ranking system found");
        }

        const place = getRankingProtected(membership, system);

        return {
          ...membership.toJSON(),
          ...player.toJSON(),
          single: place.single,
          double: place.double,
          mix: place.mix,
        } as Player & GamePlayerMembership;
      }

      return {
        ...membership.toJSON(),
        ...player.toJSON(),
      } as Player & GamePlayerMembership;
    });
  }

  /**
   * Encounter admins may always edit games; the game leader within the result edit window.
   * Returns whether the caller is an encounter admin, who is not bound by the game leader's limits.
   */
  private async _assertCanEditGames(user: Player, encounter: EncounterCompetition) {
    if (await holds(user, Permission.ChangeAnyEncounter)) return true;

    if (encounter.gameLeaderId !== user.id) {
      throw new NotFoundException("You are not the game leader");
    }

    assertResultEditWindowOpen(encounter);
    return false;
  }

  /** After the finish the game leader may still correct scores, but not who played. */
  private _assertGameLeaderKeepsPlayers(
    user: Player,
    encounter: EncounterCompetition,
    gameId: string | undefined,
    playersChanged: boolean
  ) {
    if (!playersChanged) return;
    try {
      assertEncounterNotFinished(encounter, "the players of its games");
    } catch (error) {
      this.logger.warn(
        `Game leader ${user.id} refused to change the players of game ${gameId ?? "(new)"} in encounter ${encounter.id}: ${ErrorCode.ENCOUNTER_FINISHED}`
      );
      throw error;
    }
  }

  // Logged in; encounter admins or the game leader within the window, checked inside.
  @LoggedIn()
  @Mutation(() => Game)
  async createGame(@Args("data") newGameData: GameNewInput, @User() user: Player): Promise<Game> {
    const transaction = await this._sequelize.transaction();
    try {
      const encounter = await EncounterCompetition.findByPk(newGameData.linkId, {
        transaction,
      });

      if (!encounter) {
        throw new NotFoundException(`${EncounterCompetition.name}: ${newGameData.linkId}`);
      }

      const isEncounterAdmin = await this._assertCanEditGames(user, encounter);
      if (!isEncounterAdmin) {
        this._assertGameLeaderKeepsPlayers(
          user,
          encounter,
          undefined,
          (newGameData.players?.length ?? 0) > 0
        );
      }

      const gameData = { ...newGameData };

      // Refused before anything is written (BAD-458).
      const winner = assertValidGameScore(gameData);

      const game = await Game.create(
        {
          playedAt: gameData.playedAt,
          linkId: gameData.linkId,
          linkType: gameData.linkType,
          set1Team1: gameData.set1Team1,
          set1Team2: gameData.set1Team2,
          set2Team1: gameData.set2Team1,
          set2Team2: gameData.set2Team2,
          set3Team1: gameData.set3Team1,
          set3Team2: gameData.set3Team2,
          gameType: gameData.gameType,
          // GraphQL may send null; the model type has no null.
          winner: winner as number | undefined,
          order: gameData.order,
          status: gameData.status,
        },
        { transaction }
      );

      if (gameData.players) {
        const system = await this.rankingSystemService.getPrimary();
        for (const player of gameData.players) {
          const ranking = await RankingLastPlace.findOne({
            where: {
              playerId: player.id,
              systemId: system?.id,
            },
            transaction,
          });
          await GamePlayerMembership.create(
            {
              playerId: player.id,
              gameId: game.id,
              team: player.team,
              player: player.player,
              systemId: system?.id,
              single: ranking?.single,
              double: ranking?.double,
              mix: ranking?.mix,
            },
            {
              transaction,
            }
          );
        }
      }

      // Explicit null / undefined check because we do want to pass the check
      // when the winner is "0"
      if (winner !== undefined && winner !== null) {
        await Game.updateEncounterScore(encounter, { transaction });
      }

      // if game is not a draw, update the score of the encounter
      /*  if (gameData.winner !== 0) {
        await encounter.update(
          {
            ...(gameData.winner === 1 ? { homeScore: encounter.homeScore + 1 } : {}),
            ...(gameData.winner === 2 ? { awayScore: encounter.awayScore + 1 } : {}),
          },
          { transaction }
        );
      }
 */
      await transaction.commit();
      return game;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  // Logged in; encounter admins or the game leader within the window, checked inside.
  @LoggedIn()
  @Mutation(() => Game)
  async updateGame(
    @Args("data") updateGameData: GameUpdateInput,
    @User() user: Player
  ): Promise<Game> {
    const transaction = await this._sequelize.transaction();
    let encounter: EncounterCompetition | null;
    let updatedGame: Game;
    try {
      encounter = await EncounterCompetition.findByPk(updateGameData.linkId, {
        transaction,
      });

      if (!encounter) {
        throw new NotFoundException(`${EncounterCompetition.name}: ${updateGameData.linkId}`);
      }

      const isEncounterAdmin = await this._assertCanEditGames(user, encounter);

      const gameData = { ...updateGameData };

      const game = await Game.findByPk(gameData.gameId, {
        transaction,
        include: [
          /* This is to ensure that the frontend can update game records that originated from toernooi.nl */
          {
            model: Player,
            through: { attributes: ["team", "player", "single", "double", "mix"] },
            paranoid: false,
          },
        ],
      });

      if (!game) {
        throw new NotFoundException(`${Game.name}: ${gameData.gameId}`);
      }

      // The permission was checked on the encounter, so the game must be one of its games (BAD-469).
      if (game.linkId !== encounter.id) {
        throw new GraphQLError("The game does not belong to this encounter", {
          extensions: { code: ErrorCode.BAD_USER_INPUT, field: "gameId" },
        });
      }

      if (!isEncounterAdmin && gameData.players) {
        this._assertGameLeaderKeepsPlayers(
          user,
          encounter,
          game.id,
          playersDiffer(game.players ?? [], gameData.players)
        );
      }
      // Refused before anything is written (BAD-458). A field left out keeps its stored
      // value, so the game is checked as it will be stored; update does not change the status.
      const keep = <K extends keyof GameUpdateInput & keyof Game>(key: K) =>
        gameData[key] !== undefined ? gameData[key] : game[key];
      const winner = assertValidGameScore({
        set1Team1: keep("set1Team1"),
        set1Team2: keep("set1Team2"),
        set2Team1: keep("set2Team1"),
        set2Team2: keep("set2Team2"),
        set3Team1: keep("set3Team1"),
        set3Team2: keep("set3Team2"),
        winner: keep("winner"),
        status: game.status,
      });

      const gameHasPlayedAt = game.playedAt !== null;

      // used to check the current winner of the game against the update data, to see if the score of the new loser needs to drop
      const _oldGameWinner = game.winner;

      updatedGame = await game.update(
        {
          set1Team1: gameData.set1Team1,
          set1Team2: gameData.set1Team2,
          set2Team1: gameData.set2Team1,
          set2Team2: gameData.set2Team2,
          set3Team1: gameData.set3Team1,
          set3Team2: gameData.set3Team2,
          gameType: gameData.gameType,
          // null clears the winner; the model type has no null.
          winner: winner as number | undefined,
          playedAt: gameHasPlayedAt ? game.playedAt : gameData.playedAt,
        },
        { transaction }
      );

      // if there are players in the request, replace the existing players with the new ones
      if (gameData.players) {
        // Get existing player memberships for this game
        const existingMemberships = await GamePlayerMembership.findAll({
          where: {
            gameId: game.id,
          },
          transaction,
        });

        // Create a map of existing memberships for quick lookup
        const existingMembershipMap = new Map();
        existingMemberships.forEach((membership) => {
          existingMembershipMap.set(membership.playerId, membership);
        });

        // Prepare player memberships data
        const playerMembershipsToCreate = [];
        const playerMembershipsToUpdate = [];
        const newPlayerIds = gameData.players.map((p) => p.id);

        for (const player of gameData.players) {
          const ranking = await RankingLastPlace.findOne({
            where: {
              playerId: player.id,
            },
            transaction,
          });

          const membershipData = {
            playerId: player.id,
            gameId: game.id,
            team: player.team,
            player: player.player,
            systemId: player.systemId,
            single: ranking?.single,
            double: ranking?.double,
            mix: ranking?.mix,
          };

          const existingMembership = existingMembershipMap.get(player.id);

          if (existingMembership) {
            // Check if any fields have changed
            const hasChanges =
              existingMembership.team !== membershipData.team ||
              existingMembership.player !== membershipData.player ||
              existingMembership.systemId !== membershipData.systemId ||
              existingMembership.single !== membershipData.single ||
              existingMembership.double !== membershipData.double ||
              existingMembership.mix !== membershipData.mix;

            if (hasChanges) {
              playerMembershipsToUpdate.push(membershipData);
            }
            // If no changes, we don't need to do anything for this record
          } else {
            // New membership that doesn't exist in database
            playerMembershipsToCreate.push(membershipData);
          }
        }

        // Create new memberships
        if (playerMembershipsToCreate.length > 0) {
          await GamePlayerMembership.bulkCreate(playerMembershipsToCreate, {
            transaction,
          });
        }

        // Update existing memberships that have changes
        if (playerMembershipsToUpdate.length > 0) {
          await GamePlayerMembership.bulkCreate(playerMembershipsToUpdate, {
            transaction,
            updateOnDuplicate: ["team", "player", "systemId", "single", "double", "mix"],
          });
        }

        // Remove any existing memberships that are not in the new list
        const removedMemberships = await GamePlayerMembership.destroy({
          where: {
            gameId: game.id,
            playerId: {
              [Op.notIn]: newPlayerIds,
            },
          },
          transaction,
        });

        // Players live in GamePlayerMembership, which has no timestamps: bump the game so the
        // RetryFailedEncounterSync cron sees that the data behind a failed push changed.
        const playersChanged =
          playerMembershipsToCreate.length > 0 ||
          playerMembershipsToUpdate.length > 0 ||
          removedMemberships > 0;
        if (playersChanged) {
          updatedGame.changed("updatedAt", true);
          updatedGame = await updatedGame.save({ transaction });
        }
      }

      await transaction.commit();
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }

    if (awaitsResultPush(encounter)) {
      await requestResultPush(this._syncQueue, encounter, this.logger);
    }
    return updatedGame;
  }

  @Authorize(globalClaim(Permission.SyncTournament), globalClaim(Permission.SyncCompetition))
  @Mutation(() => Boolean)
  async syncGame(
    @User() user: Player,
    @Args("gameId", { type: () => ID, nullable: true }) gameId: string,

    @Args("drawId", { type: () => ID, nullable: true }) drawId: string,
    @Args("gameCode", { type: () => ID, nullable: true }) gameCode: string
  ): Promise<boolean> {
    await this._syncQueue.add(
      Sync.ScheduleSyncTournamentGame,
      {
        gameId,
        drawId,
        gameCode,
      },
      jobOptions(Sync.ScheduleSyncTournamentGame)
    );

    return true;
  }
}

/** Whether the requested players differ from the game's current players (who, which side, which slot). */
export function playersDiffer(
  current: Array<
    Pick<Player, "id"> & { GamePlayerMembership?: Pick<GamePlayerMembership, "team" | "player"> }
  >,
  requested: Array<Pick<GameNewInputPlayers, "id" | "team" | "player">>
): boolean {
  const key = (id: string, team?: number, player?: number) => `${id}:${team}:${player}`;
  const before = new Set(
    current.map((p) => key(p.id, p.GamePlayerMembership?.team, p.GamePlayerMembership?.player))
  );
  const after = new Set(requested.map((p) => key(p.id, p.team, p.player)));
  return before.size !== after.size || [...after].some((k) => !before.has(k));
}
