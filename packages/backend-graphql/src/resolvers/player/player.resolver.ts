import { PlayerTeamsLoaderService } from "../../loaders";
import {
  Authorize,
  globalClaim,
  LoggedIn,
  Permission,
  Public,
  selfPlayer,
  User,
} from "@badman/backend-authorization";
import {
  Claim,
  Club,
  ClubPlayerMembership,
  ClubWithPlayerMembershipType,
  Game,
  GamePlayerMembership,
  GamePlayerMembershipType,
  Notification,
  PagedPlayer,
  Player,
  PlayerNewInput,
  PlayerUpdateInput,
  PlayerWithClubMembershipType,
  PlayerWithTeamMembershipType,
  playerAccountField,
  PushSubscription,
  PushSubscriptionInputType,
  RankingLastPlace,
  RankingPlace,
  RankingSystem,
  Setting,
  SettingUpdateInput,
  Team,
  TeamPlayerMembership,
  TeamWithPlayerMembershipType,
  Role,
  normaliseLoginSub,
} from "@badman/backend-database";
import {
  IsUUID,
  competitionLevels,
  enrollmentSeason,
  getRankingProtected,
  LoggingAction,
} from "@badman/utils";
import { Logger, NotFoundException, UnauthorizedException } from "@nestjs/common";
import {
  Args,
  Field,
  ID,
  InputType,
  Int,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";
import { GraphQLError } from "graphql";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { ErrorCode, ListArgs, WhereArgs, queryFixer, refuseKeyOfDeleted } from "../../utils";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { PlayerAssociationService } from "./player-association.service";
import { canSeeSide, getGameLineupAccess } from "../event/competition/lineup-visibility";
import { AuditService, softDelete } from "@badman/backend-database";

const PLAYERS_DEFAULT_TAKE = 25;
const PLAYERS_MAX_TAKE = 200;

@InputType()
export class PlayerLevelsInput {
  @Field(() => Int, { nullable: true })
  single?: number;

  @Field(() => Int, { nullable: true })
  double?: number;

  @Field(() => Int, { nullable: true })
  mix?: number;
}

/** The order of a player's places when the client sends none: newest first. */
const newestRankingPlacesOrder = (): [string, string][] => [
  ["rankingDate", "DESC"],
  ["id", "DESC"],
];

@Resolver(() => Player)
export class PlayersResolver {
  protected readonly logger = new Logger(PlayersResolver.name);

  constructor(
    private _sequelize: Sequelize,
    private pointService: PointsService,
    protected readonly rankingSystemService: RankingSystemService,
    protected readonly playerAssociations: PlayerAssociationService,
    protected readonly playerTeamsLoader: PlayerTeamsLoaderService
  ) {}

  protected async loadSystemsByIds(
    ids: (string | null | undefined)[]
  ): Promise<(id: string | null | undefined) => RankingSystem | undefined> {
    const uniqueIds = [...new Set(ids.filter((id): id is string => !!id))];
    const systems = await Promise.all(uniqueIds.map((id) => this.rankingSystemService.getById(id)));
    const map = new Map<string, RankingSystem>();
    uniqueIds.forEach((id, idx) => {
      const sys = systems[idx];
      if (sys) {
        map.set(id, sys);
      }
    });
    return (id) => (id ? map.get(id) : undefined);
  }

  private getPlayerFilters() {
    return {
      [Op.and]: [
        { memberId: { [Op.not]: null } },
        { memberId: { [Op.not]: "" } },
        { memberId: { [Op.notILike]: "%unknown%" } },
      ],
    };
  }

  @Public()
  @Query(() => Player)
  async player(@Args("id", { type: () => ID }) id: string): Promise<Player> {
    const filters = this.getPlayerFilters();

    const player = IsUUID(id)
      ? await Player.findOne({
          where: {
            [Op.and]: [{ id }, filters],
          },
        })
      : await Player.findOne({
          where: {
            [Op.and]: [{ slug: id }, filters],
          },
        });

    if (player) {
      return player;
    }

    throw new NotFoundException(id);
  }

  @Public()
  @Query(() => Player, { nullable: true })
  async me(@User() user: Player): Promise<Player | null> {
    if (user?.id) {
      return user;
    } else {
      return null;
    }
  }

  @Public()
  @Query(() => PagedPlayer)
  async players(@Args() listArgs: ListArgs): Promise<{ count: number; rows: Player[] }> {
    const options = ListArgs.toFindOptions(listArgs);
    options.limit = Math.min(options.limit ?? PLAYERS_DEFAULT_TAKE, PLAYERS_MAX_TAKE);

    const filters = this.getPlayerFilters();

    if (options.where) {
      options.where = { [Op.and]: [options.where, filters] };
    } else {
      options.where = filters;
    }

    return Player.findAndCountAll(options);
  }

  @Public()
  @ResolveField(() => [Claim], { nullable: true, middleware: [playerAccountField] })
  async claims(@Parent() player: Player, @Args() listArgs: ListArgs): Promise<Claim[]> {
    return player.getClaims(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => [Role], { nullable: true, middleware: [playerAccountField] })
  async roles(@Parent() player: Player, @Args() listArgs: ListArgs): Promise<Role[]> {
    return player.getRoles(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => [Notification])
  async notifications(@User() user: Player, @Args() listArgs: ListArgs): Promise<Notification[]> {
    // Always the caller's own notifications, whichever player the field hangs on.
    if (!user?.id) {
      return [];
    }
    return user.getNotifications(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => [String], { nullable: true, middleware: [playerAccountField] })
  async permissions(@Parent() player: Player): Promise<string[]> {
    return player.getPermissions();
  }

  @Public()
  @ResolveField(() => [RankingPlace], { description: "Default sorting: DESC" })
  async rankingPlaces(
    @Parent() player: Player,
    @Args() listArgs: ListArgs
  ): Promise<RankingPlace[]> {
    // toFindOptions always returns an order (`[]` when the client sends none),
    // which used to override this default and made take: 1 return an arbitrary
    // place (BAD-415, T024a). Without a client order: newest first.
    const options = ListArgs.toFindOptions(listArgs);
    if (!listArgs?.order?.length) {
      options.order = newestRankingPlacesOrder();
    }
    const places = await player.getRankingPlaces(options);

    const findSystem = await this.loadSystemsByIds(places.map((place) => place.systemId));

    return (
      places?.map((place) => {
        const system = findSystem(place.systemId);

        if (!system) {
          throw new NotFoundException(`${RankingSystem.name}: ${place.systemId}`);
        }

        return getRankingProtected(place, system);
      }) ?? []
    );
  }

  @Public()
  @ResolveField(() => [RankingLastPlace], {
    description: "Default sorting: DESC",
  })
  async rankingLastPlaces(
    @Parent() player: Player,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    @Args() listArgs: ListArgs
  ): Promise<RankingLastPlace[]> {
    const places = await this.playerAssociations.getPrimaryRankingLastPlaces(player);

    const findSystem = await this.loadSystemsByIds(places.map((place) => place.systemId));

    return (
      places?.map((place) => {
        const system = findSystem(place.systemId);

        if (!system) {
          throw new NotFoundException(`${RankingSystem.name}: ${place.systemId}`);
        }

        return getRankingProtected(place, system);
      }) ?? []
    );
  }

  @Public()
  @ResolveField(() => [Game])
  async games(
    @User() user: Player,
    @Parent() player: Player,
    @Args() listArgs: ListArgs
  ): Promise<Game[]> {
    const games = await player.getGames(ListArgs.toFindOptions(listArgs));
    if (user?.id && user.id === player.id) {
      return games;
    }

    // A game without a result is part of a line-up: leave it out unless the caller may see
    // the side this player is placed on.
    const visible = await Promise.all(
      games.map(async (game) =>
        canSeeSide(
          await getGameLineupAccess(user, game),
          (game as Game & { GamePlayerMembership?: GamePlayerMembership }).GamePlayerMembership
            ?.team
        )
      )
    );
    return games.filter((_, index) => visible[index]);
  }

  @Public()
  @ResolveField(() => [TeamWithPlayerMembershipType])
  async teams(
    @Parent() player: Player,
    @Args() listArgs: ListArgs,
    @Args("season", {
      nullable: true,
      description: "Include the inactive teams (this overwrites the active filter if given)",
    })
    season?: number
  ): Promise<(Team & { TeamMembership: TeamPlayerMembership })[] | Team[] | undefined> {
    const args = ListArgs.toFindOptions(listArgs);

    args.where = {
      season: season ?? enrollmentSeason(),
      ...args.where,
    };

    // Batched per request for a plain filter without order or paging, which is
    // what player lists send (BAD-415); anything else keeps the per-player query.
    if (
      player.id &&
      !listArgs.order?.length &&
      listArgs.take == null &&
      !listArgs.skip &&
      PlayerTeamsLoaderService.canBatch(args.where)
    ) {
      return this.playerTeamsLoader.teams(player.id, args.where);
    }
    const teams = await player.getTeams(args);
    // The captain always sees the team, also when not on its list (S1-V6, BAD-497), as on the
    // batched path. Not for a paged query (it would add to every page) or a filter on the
    // membership, which a captained team does not have.
    if (
      !player.id ||
      listArgs.take != null ||
      listArgs.skip ||
      mentionsTeamMembership(args.where)
    ) {
      return teams;
    }
    const captained = await Team.findAll({
      where: { [Op.and]: [args.where, { captainId: player.id }] },
    });
    const listed = new Set(teams.map((team) => team.id));
    return [...teams, ...captained.filter((team) => !listed.has(team.id))];
  }

  @Public()
  @ResolveField(() => [ClubWithPlayerMembershipType], { nullable: true })
  async clubs(
    @Parent() player: Player,
    @Args() listArgs: ListArgs,
    @Args("includeHistorical", {
      nullable: true,
      description: "Include the historical clubs",
      defaultValue: false,
      type: () => Boolean,
    })
    historical = false
  ): Promise<(Club & { ClubMembership: ClubPlayerMembership })[] | Club[] | undefined> {
    const args = ListArgs.toFindOptions(listArgs);
    if (!historical) {
      const now = new Date();
      args.where = {
        ...args.where,
        [`$${ClubPlayerMembership.name}.confirmed$`]: true,
        [`$${ClubPlayerMembership.name}.start$`]: {
          [Op.lt]: now,
        },
        [Op.or]: [
          {
            [`$${ClubPlayerMembership.name}.end$`]: {
              [Op.gt]: now,
            },
          },
          {
            [`$${ClubPlayerMembership.name}.end$`]: {
              [Op.is]: null,
            },
          },
        ],
      };
    }
    return await player.getClubs({
      ...args,
    });
  }

  @Public()
  @ResolveField(() => Setting, { nullable: true, middleware: [playerAccountField] })
  async setting(@Parent() player: Player): Promise<Setting | null> {
    const setting = await player.getSetting();
    if (setting) return setting;

    // A player with a login and no settings row gets the defaults, unsaved: reading never
    // writes (BAD-470). The row is created by the first update. Federation-imported players
    // without a login get none.
    return player.sub ? Setting.build({ playerId: player.id }) : null;
  }

  @Authorize(globalClaim(Permission.AddPlayer))
  @Mutation(() => Player)
  async createPlayer(
    @Args("data") data: PlayerNewInput,
    @Args("levels", { type: () => PlayerLevelsInput, nullable: true }) levels?: PlayerLevelsInput
  ) {
    // A login is linked through the profile claim, never on creation (BAD-469).
    if (normaliseLoginSub(data.sub) !== null) {
      throw new GraphQLError("A new player cannot be linked to a login", {
        extensions: { code: ErrorCode.BAD_USER_INPUT, field: "sub" },
      });
    }
    const { sub: _sub, ...playerData } = data;

    const system = await RankingSystem.findOne({
      where: { primary: true },
      attributes: ["id", "amountOfLevels", "maxDiffLevels"],
    });

    const lowestLevel = system?.amountOfLevels ?? 12;
    const given = { single: levels?.single, double: levels?.double, mix: levels?.mix };
    for (const [field, value] of Object.entries(given)) {
      if (value == null) continue;
      if (!Number.isInteger(value) || value < 1 || value > lowestLevel) {
        throw new GraphQLError(`${field} must be an integer between 1 and ${lowestLevel}`, {
          extensions: { code: ErrorCode.BAD_USER_INPUT, field, value },
        });
      }
    }
    // A manually created player starts at 12 unless the caller gives levels;
    // a missing one gets the best plus two, and given levels further apart
    // are brought within two of the best one (C700 art. 707.3 and 712;
    // BAD-408).
    const startLevels = competitionLevels(given, system ?? undefined);

    // Do transaction
    const transaction = await this._sequelize.transaction();

    try {
      await refuseKeyOfDeleted("Player", "memberId", playerData.memberId, transaction);
      const player = await Player.create(
        {
          ...playerData,
        },
        { transaction }
      );

      if (system) {
        await RankingLastPlace.findOrCreate({
          where: { playerId: player.id, systemId: system.id },
          defaults: {
            playerId: player.id,
            systemId: system.id,
            ...startLevels,
            gender: player.gender,
          },
          transaction,
        });
      }

      await transaction.commit();

      return player;
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
  }

  @Authorize(globalClaim(Permission.EditAnyPlayer))
  @Mutation(() => Player)
  async updatePlayer(@User() user: Player, @Args("data") data: PlayerUpdateInput) {
    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const player = await Player.findByPk(data.id, { transaction });

      if (!player) {
        throw new NotFoundException(`${Player.name}: ${data.id}`);
      }

      const { sub, ...changes } = data;
      const storedSub = player.sub;
      const subChange = loginSubChange(storedSub, sub);
      const result = await player.update({ ...changes, ...subChange }, { transaction });
      if ("sub" in subChange) {
        // The reverse of a profile claim: the login no longer opens this profile.
        await AuditService.record(
          {
            action: LoggingAction.ProfileUnlinked,
            actorId: user.id,
            entity: "Player",
            id: player.id,
            before: { sub: storedSub },
            after: { sub: null },
          },
          transaction
        );
      }

      // Commit transaction
      await transaction.commit();

      return result;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Authorize(globalClaim(Permission.DeletePlayer))
  @Mutation(() => Boolean)
  async removePlayer(@User() user: Player, @Args("id", { type: () => ID }) id: string) {
    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const player = await Player.findByPk(id, { transaction });

      if (!player) {
        throw new NotFoundException(`${Player.name}: ${id}`);
      }

      // Soft delete (BAD-475): the player's games, entries, memberships and ranking stay.
      await softDelete("Player", [player.id], user.id, transaction);
      // Only the member id: the entry outlives the profile, its personal data does not.
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Player",
          id: player.id,
          before: { memberId: player.memberId },
        },
        transaction
      );

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @Authorize(
    selfPlayer((args: { settings: SettingUpdateInput }) => args.settings?.playerId),
    globalClaim(Permission.EditAnyPlayer)
  )
  @Mutation(() => Boolean)
  async updateSetting(@Args("settings") settingsInput: SettingUpdateInput): Promise<boolean> {
    const user = await Player.findByPk(settingsInput.playerId);
    if (!user) {
      throw new UnauthorizedException();
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      let setting = await user.getSetting({ transaction });

      if (!setting) {
        setting = new Setting({
          playerId: user.id,
        });
        await setting.save({ transaction });
      }

      // The policy checked `playerId`; the row is the player's own setting, so
      // neither the input's `id` nor its `playerId` may change which row is written.
      const changes: Partial<SettingUpdateInput> = { ...settingsInput };
      delete changes.id;
      delete changes.playerId;
      await setting.update(changes, { transaction });

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  @LoggedIn()
  @Mutation(() => Boolean)
  async addPushSubScription(
    @User() user: Player,
    @Args("subscription") subscription: PushSubscriptionInputType
  ): Promise<boolean> {
    if (!user || !user?.id) {
      return false;
    }

    let settings = await user?.getSetting();

    if (!settings) {
      settings = new Setting({
        playerId: user.id,
      });
    }

    // check if the subscription already exists
    const existing = settings?.pushSubscriptions?.find(
      (sub) => sub.endpoint === subscription.endpoint
    );

    if (!existing) {
      this.logger.debug(
        `Adding subscription for player ${user.fullName} (${subscription.endpoint})`
      );
      settings.pushSubscriptions.push({
        endpoint: subscription.endpoint,
        expirationTime: subscription.expirationTime,
        keys: {
          p256dh: subscription.keys?.p256dh,
          auth: subscription.keys?.auth,
        },
      } as PushSubscription);
      settings.changed("pushSubscriptions", true);
      await settings.save();
    }

    return true;
  }

  @Authorize(globalClaim(Permission.ResyncPoints))
  @Mutation(() => Boolean)
  async recalculatePlayerRankingPoints(
    @User() user: Player,
    @Args("playerId", { type: () => ID }) playerId: string,
    @Args("startDate", { nullable: true }) startDate?: Date,
    @Args("endDate", { nullable: true }) endDate?: Date,
    @Args("systemId", { nullable: true }) systemId?: string
  ): Promise<boolean> {
    const player = await Player.findByPk(playerId);
    if (!player) {
      throw new NotFoundException(`${Player.name}: ${playerId}`);
    }

    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const system = systemId
        ? await this.rankingSystemService.getById(systemId)
        : await this.rankingSystemService.getPrimary();

      if (!system) {
        throw new NotFoundException(`No ranking system found for ${systemId || "primary"}`);
      }

      // find all games
      const games = await player.getGames({
        where: {
          playedAt: {
            [Op.between]: [startDate, endDate],
          },
        },
      });

      for (const game of games) {
        await this.pointService.createRankingPointforGame(system, game, {
          transaction,
        });
      }

      this.logger.log(`Recalculated ${games.length} ranking points for player ${playerId}`);

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }
}

@Resolver(() => GamePlayerMembershipType)
export class GamePlayersResolver extends PlayersResolver {
  @Public()
  @ResolveField(() => RankingPlace)
  async rankingPlace(
    @Parent() player: Player & { GamePlayerMembership: GamePlayerMembership },
    @Args() listArgs: WhereArgs
  ): Promise<RankingPlace> {
    const game = await Game.findByPk(player.GamePlayerMembership.gameId, {
      attributes: ["playedAt"],
    });

    if (!game) {
      throw new NotFoundException(`${Game.name}: ${player.GamePlayerMembership.gameId}`);
    }

    const places = await RankingPlace.findAll({
      where: {
        ...queryFixer(listArgs.where),
        playerId: player.id,
        rankingDate: { [Op.lte]: game.playedAt },
      },
      order: [["rankingDate", "DESC"]],
      limit: 1,
    });

    return places[0];
  }
}

@Resolver(() => PlayerWithTeamMembershipType)
export class PlayerTeamResolver extends PlayersResolver {
  protected override readonly logger = new Logger(PlayerTeamResolver.name);

  @Public()
  @ResolveField(() => [RankingLastPlace])
  override async rankingLastPlaces(
    @Parent() player: Player,
    @Args() listArgs: ListArgs
  ): Promise<RankingLastPlace[]> {
    const args = ListArgs.toFindOptions(listArgs);

    const primary = await this.rankingSystemService.getPrimary();
    args.where = {
      ...args.where,
      systemId: primary?.id,
      playerId: player.id,
    };

    const places = await RankingLastPlace.findAll(args);

    const findSystem = await this.loadSystemsByIds(places.map((place) => place.systemId));

    return (
      places?.map((place) => {
        const system = findSystem(place.systemId);

        if (!system) {
          throw new NotFoundException(`${RankingSystem.name}: ${place.systemId}`);
        }

        return getRankingProtected(place, system);
      }) ?? []
    );
  }

  @Public()
  @ResolveField(() => [RankingPlace], {
    description: "(Default) sorting: DESC \n\r(Default) take: 1",
  })
  override async rankingPlaces(
    @Parent() player: Player,
    @Args() listArgs: ListArgs
  ): Promise<RankingPlace[]> {
    const args = ListArgs.toFindOptions({
      order: [{ direction: "DESC", field: "rankingDate" }],
      take: 1,
      ...listArgs,
    });

    args.where = {
      ...args.where,
      playerId: player.id,
    };

    const places = await RankingPlace.findAll(args);

    const findSystem = await this.loadSystemsByIds(places.map((place) => place.systemId));

    return (
      places?.map((place) => {
        const system = findSystem(place.systemId);

        if (!system) {
          throw new NotFoundException(`${RankingSystem.name}: ${place.systemId}`);
        }

        return getRankingProtected(place, system);
      }) ?? []
    );
  }

  @Public()
  @ResolveField(() => TeamPlayerMembership, { nullable: true })
  async teamMembership(
    @Parent() player: Player & { TeamPlayerMembership: TeamPlayerMembership }
  ): Promise<TeamPlayerMembership> {
    return player.TeamPlayerMembership;
  }
}

@Resolver(() => PlayerWithClubMembershipType)
export class PlayerClubResolver extends PlayersResolver {
  @Public()
  @ResolveField(() => ClubPlayerMembership, { nullable: true })
  async clubMembership(
    @Parent() player: Player & { ClubPlayerMembership: ClubPlayerMembership }
  ): Promise<ClubPlayerMembership> {
    return player.ClubPlayerMembership;
  }
}

/**
 * What an update does with the login link (BAD-469). The player form sends the
 * stored value back, or the placeholder `N/A` when there is none: both leave it
 * as it is. Clearing it unlinks the login. Linking another login only happens
 * through the profile claim.
 */
function loginSubChange(stored: string | null | undefined, sent: string | null | undefined) {
  if (sent === undefined) return {};
  const current = normaliseLoginSub(stored);
  const wanted = normaliseLoginSub(sent);
  if (wanted === current) return {};
  if (wanted === null) return { sub: null as unknown as string };
  throw new GraphQLError("A login is linked through the profile claim", {
    extensions: { code: ErrorCode.BAD_USER_INPUT, field: "sub" },
  });
}

/** Whether a team filter refers to the player's membership (`$TeamPlayerMembership.…$`). */
function mentionsTeamMembership(where: unknown): boolean {
  if (Array.isArray(where)) return where.some(mentionsTeamMembership);
  if (!where || typeof where !== "object") return false;
  const record = where as Record<string | symbol, unknown>;
  return (
    Object.keys(record).some((key) => key.includes("TeamPlayerMembership")) ||
    Reflect.ownKeys(record).some((key) => mentionsTeamMembership(record[key]))
  );
}
