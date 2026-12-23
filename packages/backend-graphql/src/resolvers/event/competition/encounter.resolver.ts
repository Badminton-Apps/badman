import {
  Authorize,
  clubClaim,
  forClub,
  globalClaim,
  holds,
  LoggedIn,
  Permission,
  Public,
  User,
} from "@badman/backend-authorization";
import {
  awayClubOfEncounter,
  gameLeaderOfEncounter,
  homeClubOfEncounter,
} from "./encounter.policies";
import {
  EncounterValidationInput,
  EncounterValidationOutput,
  EncounterValidationService,
} from "@badman/backend-change-encounter";
import {
  Assembly,
  Comment,
  DrawCompetition,
  EncounterChange,
  EncounterChangeDate,
  EncounterCompetition,
  Game,
  Location,
  Logging,
  Player,
  RankingSystem,
  Team,
  updateEncounterCompetitionInput,
  updateTempTeamCaptainInput,
} from "@badman/backend-database";
import {
  ChangeEncounterDateStatus,
  ChangeEncounterParty,
  EncounterChangeViewState,
  GameLinkType,
  hasEncounterStarted,
  LoggingAction,
} from "@badman/utils";
import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import { EncounterChangeService } from "./encounter-change.service";
import {
  gamePlayerFilterAsSubquery,
  orderReferencesGames,
  referencesGames,
} from "./encounter-filters";
import { GraphQLError } from "graphql";
import {
  assertEncounterNotFinished,
  assertEncounterNotStarted,
  assertGameLeaderWindowOpen,
  assertResultEditWindowOpen,
} from "./result-edit-window";
import {
  canSeeSide,
  getLineupAccess,
  isGamePlayed,
  restrictPlayerFilterToPlayedGames,
} from "./lineup-visibility";
import { Sync, SyncQueue, jobOptions } from "@badman/backend-queue";
import { requestResultPush } from "./result-push";
import { PointsService, RankingSystemService } from "@badman/backend-ranking";
import { InjectQueue } from "@nestjs/bull";
import {
  BadRequestException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  Args,
  Field,
  ID,
  Int,
  Mutation,
  ObjectType,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";
import { Queue } from "bull";
import { Sequelize } from "sequelize-typescript";
import { QueryTypes, Op, literal } from "sequelize";
import { ListArgs } from "../../../utils";
import { ErrorCode } from "../../../utils/error-codes";
import {
  DrawCompetitionLoaderService,
  EncounterListLoaderService,
  PlayerLoaderService,
  TeamLoaderService,
} from "../../../loaders";

@ObjectType()
export class PagedEncounterCompetition {
  @Field(() => Int)
  count?: number;

  @Field(() => [EncounterCompetition])
  rows?: EncounterCompetition[];
}

@ObjectType()
export class PlayerEncounterCompetition {
  @Field(() => Int)
  count?: number;

  @Field(() => [EncounterCompetition])
  rows?: EncounterCompetition[];
}

const tempCaptainKey = {
  home: "tempHomeCaptainId",
  away: "tempAwayCaptainId",
} as const;

@Resolver(() => EncounterCompetition)
export class EncounterCompetitionResolver {
  private readonly logger = new Logger(EncounterCompetitionResolver.name);

  constructor(
    @InjectQueue(SyncQueue) private syncQueue: Queue,
    private _sequelize: Sequelize,
    private _pointService: PointsService,
    private encounterValidationService: EncounterValidationService,
    private encounterGamesService: EncounterGamesGenerationService,
    private readonly rankingSystemService: RankingSystemService,
    private readonly teamLoader: TeamLoaderService,
    private readonly drawLoader: DrawCompetitionLoaderService,
    private readonly encounterChangeService: EncounterChangeService,
    private readonly encounterLoader: EncounterListLoaderService,
    private readonly playerLoader: PlayerLoaderService
  ) {}

  @Public()
  @Query(() => EncounterCompetition)
  async encounterCompetition(
    @Args("id", { type: () => ID }) id: string
  ): Promise<EncounterCompetition> {
    const encounterCompetition = await EncounterCompetition.findByPk(id);

    if (!encounterCompetition) {
      throw new NotFoundException(id);
    }
    return encounterCompetition;
  }

  @Public()
  @Query(() => [EncounterCompetition])
  async playerEncounterCompetitions(
    @User() user: Player,
    @Args() listArgs: ListArgs
  ): Promise<EncounterCompetition[]> {
    // Checked before the lookup: a refused page size or filter is the caller's error, not one
    // the catch below hides behind an empty list (BAD-470).
    const findOptions = ListArgs.toFindOptions({
      ...listArgs,
      take: listArgs.take || 3,
      skip: listArgs.skip || 0,
      order: listArgs.order || [{ field: "date", direction: "DESC" }],
    });

    try {
      // Use the provided playerId or fall back to the logged-in user's ID
      const targetPlayerId = user?.id;

      this.logger.log(
        `[playerEncounterCompetitions] Query for player ${targetPlayerId} - take: ${listArgs.take}, skip: ${listArgs.skip}, order: ${JSON.stringify(listArgs.order)}`
      );

      if (!targetPlayerId) {
        this.logger.warn("[playerEncounterCompetitions] No player ID found");
        return [];
      }

      // Each UNION branch starts from the player and reaches their encounters
      // through an index (S2 research C1); UNION removes duplicates. These are the
      // player's own encounters, so a deleted team counts too (raw SQL skips paranoid, BAD-475). Only for
      // those candidates does the correlated count check "8 completed games",
      // instead of aggregating every competition game first.
      const queryResult = await this._sequelize.query(
        `
        WITH candidates AS (
          -- 1. Game leader / temp captains
          SELECT ec.id, ec."date"
          FROM event."EncounterCompetitions" ec
          WHERE ec."gameLeaderId" = :playerId
            OR ec."tempHomeCaptainId" = :playerId
            OR ec."tempAwayCaptainId" = :playerId
          UNION
          -- 2. Home team captain
          SELECT ec.id, ec."date"
          FROM "Teams" t
          JOIN event."EncounterCompetitions" ec ON ec."homeTeamId" = t.id
          WHERE t."captainId" = :playerId
          UNION
          -- 3. Away team captain
          SELECT ec.id, ec."date"
          FROM "Teams" t
          JOIN event."EncounterCompetitions" ec ON ec."awayTeamId" = t.id
          WHERE t."captainId" = :playerId
          UNION
          -- 4. Home team member (active membership)
          SELECT ec.id, ec."date"
          FROM "TeamPlayerMemberships" tpm
          JOIN event."EncounterCompetitions" ec ON ec."homeTeamId" = tpm."teamId"
          WHERE tpm."playerId" = :playerId
            AND tpm."start" <= ec."date"
            AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
          UNION
          -- 5. Away team member (active membership)
          SELECT ec.id, ec."date"
          FROM "TeamPlayerMemberships" tpm
          JOIN event."EncounterCompetitions" ec ON ec."awayTeamId" = tpm."teamId"
          WHERE tpm."playerId" = :playerId
            AND tpm."start" <= ec."date"
            AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
          UNION
          -- 6. Game player
          SELECT ec.id, ec."date"
          FROM event."GamePlayerMemberships" gpm
          JOIN event."Games" g ON g.id = gpm."gameId" AND g."linkType" = 'competition'
          JOIN event."EncounterCompetitions" ec ON ec.id = g."linkId"
          WHERE gpm."playerId" = :playerId
        )
        SELECT c.id, c."date"
        FROM candidates c
        WHERE c."date" IS NOT NULL
          AND (SELECT count(*) FROM event."Games" g
               WHERE g."linkId" = c.id
                 AND g."linkType" = 'competition'
                 AND g."winner" IS NOT NULL
                 AND g."winner" != 0) = 8
      `,
        {
          replacements: { playerId: targetPlayerId },
          type: QueryTypes.SELECT,
        }
      );

      // Safely handle the query results
      if (!Array.isArray(queryResult)) {
        this.logger.error("[playerEncounterCompetitions] Query result is not an array", {
          resultType: typeof queryResult,
          hasStack: "stack" in (queryResult || {}),
        });
        return [];
      }

      // Extract encounter IDs from the results
      const encounterIds: string[] = [];
      for (const row of queryResult) {
        if (row && typeof row === "object" && "id" in row && typeof row.id === "string") {
          encounterIds.push(row.id);
        }
      }

      if (encounterIds.length === 0) {
        this.logger.log("[playerEncounterCompetitions] No encounters found for player");
        return [];
      }

      // Fetch the actual encounter records
      const encounters = await EncounterCompetition.findAll({
        ...findOptions,
        where: {
          id: {
            [Op.in]: encounterIds,
          },
        },
      });

      this.logger.log(
        `[playerEncounterCompetitions] Returning ${encounters.length} encounters for player ${targetPlayerId}`
      );
      return encounters;
    } catch (error) {
      this.logger.error("[playerEncounterCompetitions] Error occurred:", error);
      // Always return an empty array instead of letting the error bubble up
      // This prevents Content-Type mismatch issues when clients disconnect
      return [];
    }
  }

  // @Query(() => PagedEncounterCompetition)
  // async encounterCompetitions(
  //   @Args() listArgs: ListArgs,
  // ): Promise<{ count: number; rows: EncounterCompetition[] }> {
  //   return EncounterCompetition.findAndCountAll({
  //     ...ListArgs.toFindOptions(listArgs),
  //     include: [
  //       {
  //         model: Team,
  //         as: 'home',
  //       },
  //       {
  //         model: Team,
  //         as: 'away',
  //       },
  //     ],
  //   });
  // }

  @Public()
  @Query(() => PagedEncounterCompetition)
  async encounterCompetitions(
    @Args() listArgs: ListArgs
  ): Promise<{ count: number; rows: EncounterCompetition[] }> {
    try {
      // Games and their players are only joined when the filter or the order
      // still refers to them. The games field resolver loads games itself, so
      // the join only serves the filter, and it multiplies every encounter by
      // its games and players (S2 research C3). The player calendar's
      // "$games.players.id$" filter becomes an id subquery, so it needs no join
      // either (BAD-414).
      // The players of a game without a result are a line-up: a filter may not
      // search them, in the subquery or in the join.
      const findOptions = ListArgs.toFindOptions(listArgs);
      const rewritten = gamePlayerFilterAsSubquery(findOptions.where, (playerIds) =>
        literal(
          `(SELECT "g"."linkId" FROM event."Games" AS "g"
            JOIN event."GamePlayerMemberships" AS "gpm" ON "gpm"."gameId" = "g"."id"
            WHERE "g"."linkType" = ${this._sequelize.escape(GameLinkType.COMPETITION)}
              AND "g"."winner" IS NOT NULL AND "g"."winner" <> 0
              AND "gpm"."playerId" IN (${playerIds.map((id) => this._sequelize.escape(id)).join(", ")}))`
        )
      );
      // All or nothing: if another games condition is left, keep the original
      // filter so both conditions still apply to the same joined game.
      const where = referencesGames(rewritten)
        ? restrictPlayerFilterToPlayedGames(findOptions.where, "games.players", "games.winner")
        : rewritten;
      const filtersOnGames = referencesGames(where) || orderReferencesGames(listArgs.order);
      const result = await EncounterCompetition.findAndCountAll({
        include: [
          {
            model: Team,
            as: "home",
            required: false,
            paranoid: false,
          },
          {
            model: Team,
            as: "away",
            required: false,
            paranoid: false,
          },
          ...(filtersOnGames
            ? [
                {
                  model: Game,
                  as: "games",
                  required: false,
                  include: [
                    {
                      model: Player,
                      as: "players",
                      attributes: [],
                      required: false,
                      paranoid: false,
                    },
                  ],
                },
              ]
            : []),
        ],
        ...findOptions,
        where,
      });

      return result;
    } catch (error) {
      this.logger.error("[encounterCompetitions] Error occurred:", error);
      // Return empty result set instead of letting error bubble up
      return { count: 0, rows: [] };
    }
  }

  @Public()
  @ResolveField(() => DrawCompetition)
  async drawCompetition(
    @Parent() encounter: EncounterCompetition
  ): Promise<DrawCompetition | null> {
    try {
      return await this.drawLoader.load(encounter.drawId);
    } catch (error) {
      this.logger.debug(
        "[drawCompetition] Client disconnected or error occurred:",
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }

  @Public()
  @ResolveField(() => Location)
  async location(@Parent() encounter: EncounterCompetition): Promise<Location | null> {
    try {
      return await this.encounterLoader.location(encounter.locationId);
    } catch (error) {
      this.logger.debug(
        "[location] Client disconnected or error occurred:",
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }

  @Public()
  @ResolveField(() => Team)
  async home(@Parent() encounter: EncounterCompetition): Promise<Team | null> {
    try {
      return await this.teamLoader.load(encounter.homeTeamId);
    } catch (error) {
      this.logger.debug(
        "[home] Client disconnected or error occurred:",
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }

  @Public()
  @ResolveField(() => Team)
  async away(@Parent() encounter: EncounterCompetition): Promise<Team | null> {
    try {
      return await this.teamLoader.load(encounter.awayTeamId);
    } catch (error) {
      this.logger.debug(
        "[away] Client disconnected or error occurred:",
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }

  @Public()
  @ResolveField(() => [Assembly])
  async assemblies(
    @User() user: Player,
    @Parent() encounter: EncounterCompetition,
    @Args() listArgs: ListArgs
  ): Promise<Assembly[]> {
    if (!user?.id) {
      return [];
    }
    const options = ListArgs.toFindOptions(listArgs);
    const assemblies = ListArgs.isEmpty(listArgs)
      ? await this.encounterLoader.assemblies(encounter.id)
      : await encounter.getAssemblies(options);

    const access = await getLineupAccess(user, encounter);
    if (access.home && access.away) {
      return assemblies;
    }

    // A team whose line-up the caller may not see yet still reports that a line-up was saved
    // and whether it is complete, without its content. The caller's filter is only applied to
    // those rows on the columns that stay visible, so it cannot be used to probe the content.
    const hiddenTeamIds = [
      access.home ? null : encounter.homeTeamId,
      access.away ? null : encounter.awayTeamId,
    ].filter((id): id is string => !!id);
    const visible = assemblies.filter(
      (assembly) => !assembly.teamId || !hiddenTeamIds.includes(assembly.teamId)
    );
    if (hiddenTeamIds.length === 0) {
      return visible;
    }

    const callerWhere = (options.where ?? {}) as Record<string, unknown>;
    const statusWhere = Object.fromEntries(
      ["id", "teamId", "isComplete"]
        .filter((key) => key in callerWhere)
        .map((key) => [key, callerWhere[key]])
    );
    // Without arguments the batched rows already hold every line-up of the encounter.
    const hidden = ListArgs.isEmpty(listArgs)
      ? assemblies.filter(
          (assembly) => !!assembly.teamId && hiddenTeamIds.includes(assembly.teamId)
        )
      : await encounter.getAssemblies({
          where: { [Op.and]: [statusWhere, { teamId: { [Op.in]: hiddenTeamIds } }] },
        });

    return [
      ...visible,
      ...hidden.map(
        (assembly) =>
          ({
            id: assembly.id,
            teamId: assembly.teamId,
            isComplete: assembly.isComplete,
            createdAt: assembly.createdAt,
            updatedAt: assembly.updatedAt,
          }) as Assembly
      ),
    ];
  }

  @Public()
  @ResolveField(() => EncounterChange, { nullable: true })
  async encounterChange(
    @Parent() encounter: EncounterCompetition
  ): Promise<EncounterChange | null> {
    return this.encounterLoader.latestChange(encounter.id);
  }

  @Public()
  @ResolveField(() => [EncounterChange], { nullable: true })
  async encounterChanges(@Parent() encounter: EncounterCompetition): Promise<EncounterChange[]> {
    return EncounterChange.findAll({
      where: { encounterId: encounter.id },
      order: [["createdAt", "DESC"]],
    });
  }

  @Public()
  @ResolveField(() => EncounterChangeViewState, { nullable: true })
  async changeStatus(
    @Parent() encounter: EncounterCompetition,
    @User() user: Player
  ): Promise<EncounterChangeViewState | null> {
    const encounterChange = await this._getLatestEncounterChange(encounter.id, {
      include: [{ model: EncounterChangeDate }],
    });

    if (!encounterChange) return null;

    const [homeTeam, awayTeam] = await Promise.all([
      this.teamLoader.load(encounter.homeTeamId),
      this.teamLoader.load(encounter.awayTeamId),
    ]);

    const isAdmin = await holds(user, Permission.ChangeAnyEncounter);
    const isHome =
      isAdmin ||
      (homeTeam != null &&
        (await holds(user, forClub(homeTeam.clubId, Permission.ChangeEncounter))));
    const isAway =
      !isHome &&
      awayTeam != null &&
      (await holds(user, forClub(awayTeam.clubId, Permission.ChangeEncounter)));

    if (!isHome && !isAway) return null;

    const viewerParty = isHome ? ChangeEncounterParty.HOME : ChangeEncounterParty.AWAY;

    // Exclude historical dates (NULL status from pre-migration rows)
    const dates = (encounterChange.dates ?? []).filter((d) => d.status != null);

    if (dates.some((d) => d.status === ChangeEncounterDateStatus.ACCEPTED)) {
      return EncounterChangeViewState.MOVED;
    }

    const liveDates = dates.filter(
      (d) =>
        d.status === ChangeEncounterDateStatus.PENDING ||
        d.status === ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED
    );

    if (liveDates.length > 0) {
      return encounterChange.lastActionBy === viewerParty
        ? EncounterChangeViewState.PROPOSAL_SENT
        : EncounterChangeViewState.ACTION_REQUIRED;
    }

    // All dates are REJECTED or RESOLVED — no live dates remain
    return encounterChange.lastActionBy === viewerParty
      ? EncounterChangeViewState.ACTION_REQUIRED
      : EncounterChangeViewState.REJECTED_WAITING;
  }

  @Public()
  @ResolveField(() => Boolean)
  async isPlayerPlayed(
    @User() user: Player,
    @Parent() encounter: EncounterCompetition,
    @Args("playerId", { type: () => ID, nullable: true }) playerId?: string
  ): Promise<boolean> {
    if (!playerId) {
      return false;
    }

    const games = await this.encounterLoader.games(encounter.id);
    const players = await Promise.all(
      games.map((game) => this.encounterLoader.gamePlayers(game.id))
    );
    const placed = games.flatMap((game, index) =>
      players[index]
        .filter(({ player }) => player.id === playerId)
        .map(({ membership }) => ({ game, side: membership.team }))
    );
    if (placed.some(({ game }) => isGamePlayed(game))) {
      return true;
    }
    if (placed.length === 0) {
      return false;
    }

    // Only placed in games without a result: that is the line-up, not a played game.
    const access = await getLineupAccess(user, encounter);
    return placed.some(({ side }) => canSeeSide(access, side));
  }

  @Public()
  @ResolveField(() => [Game])
  async games(@Parent() encounter: EncounterCompetition): Promise<Game[]> {
    try {
      return await this.encounterLoader.games(encounter.id);
    } catch (error) {
      this.logger.debug(
        "[games] Client disconnected or error occurred:",
        error instanceof Error ? error.message : String(error)
      );
      return [];
    }
  }

  @Public()
  @ResolveField(() => Player)
  async gameLeader(@Parent() encounter: EncounterCompetition): Promise<Player | null> {
    try {
      return await this.playerLoader.load(encounter.gameLeaderId);
    } catch (error) {
      this.logger.debug(
        "[gameLeader] Client disconnected or error occurred:",
        error instanceof Error ? error.message : String(error)
      );
      return null;
    }
  }

  @Public()
  @ResolveField(() => Player)
  async tempHomeCaptain(@Parent() encounter: EncounterCompetition): Promise<Player> {
    return this.playerLoader.load(encounter.tempHomeCaptainId) as Promise<Player>;
  }

  @Public()
  @ResolveField(() => Player)
  async tempAwayCaptain(@Parent() encounter: EncounterCompetition): Promise<Player> {
    return this.playerLoader.load(encounter.tempAwayCaptainId) as Promise<Player>;
  }

  @Public()
  @ResolveField(() => Player)
  async enteredBy(@Parent() encounter: EncounterCompetition): Promise<Player> {
    return encounter.getEnteredBy({ paranoid: false });
  }

  @Public()
  @ResolveField(() => Player)
  async acceptedBy(@Parent() encounter: EncounterCompetition): Promise<Player> {
    return encounter.getAcceptedBy({ paranoid: false });
  }

  @Public()
  @ResolveField(() => [Comment], { nullable: true })
  async homeComments(@Parent() encounter: EncounterCompetition): Promise<Comment[]> {
    return encounter.getHomeComments();
  }

  @Public()
  @ResolveField(() => [Comment], { nullable: true })
  async awayComments(@Parent() encounter: EncounterCompetition): Promise<Comment[]> {
    return encounter.getAwayComments();
  }

  @Public()
  @ResolveField(() => Comment, { nullable: true })
  async gameLeaderComments(@Parent() encounter: EncounterCompetition): Promise<Comment[]> {
    return encounter.getGameLeaderComments();
  }

  @Public()
  @ResolveField(() => [Comment], { nullable: true })
  async homeCommentsChange(@Parent() encounter: EncounterCompetition): Promise<Comment[]> {
    return encounter.getHomeComments();
  }

  @Public()
  @ResolveField(() => [Comment], { nullable: true })
  async awayCommentsChange(@Parent() encounter: EncounterCompetition): Promise<Comment[]> {
    return encounter.getAwayComments();
  }

  @Public()
  @ResolveField(() => [Comment], { nullable: true })
  async confirmComments(@Parent() encounter: EncounterCompetition): Promise<Comment[]> {
    return encounter.getConfirmComments() || [];
  }

  @Public()
  @ResolveField(() => EncounterValidationOutput, {
    description: `Validate the ChangeEncounter`,
  })
  async validateEncounter(
    @User() user: Player,
    @Parent() encounter: EncounterCompetition,
    @Args("validationData", { nullable: true }) data: EncounterValidationInput
  ): Promise<EncounterValidationOutput> {
    return this.encounterValidationService.validate(
      {
        ...data,
        encounterId: encounter.id,
      },
      {
        playerId: user.id,
        teamId: data.teamId,
        clubId: data.clubId,
      }
    );
  }

  @Authorize(
    globalClaim(Permission.ChangeAnyEncounter),
    clubClaim(Permission.EnterResults, homeClubOfEncounter),
    clubClaim(Permission.EnterResults, awayClubOfEncounter),
    gameLeaderOfEncounter
  )
  @Mutation(() => Boolean)
  async generateEncounterGames(
    @Args("encounterId", { type: () => ID }) encounterId: string
  ): Promise<boolean> {
    const encounter = await EncounterCompetition.findByPk(encounterId, { attributes: ["id"] });

    if (!encounter) {
      throw new NotFoundException(`${EncounterCompetition.name}: ${encounterId}`);
    }

    await this.encounterGamesService.generateGames(encounterId);
    return true;
  }

  @Authorize(globalClaim(Permission.ChangeAnyEncounter))
  @Mutation(() => EncounterCompetition)
  async adminChangeEncounterDate(
    @User() user: Player,
    @Args("id", { type: () => ID }) id: string,
    @Args("date") date: Date,
    @Args("locationId", { type: () => ID, nullable: true }) locationId: string | undefined,
    @Args("updateBadman") updateBadman: boolean,
    @Args("updateVisual") updateVisual: boolean
  ): Promise<EncounterCompetition> {
    const encounter = await EncounterCompetition.findByPk(id);

    if (!encounter) {
      throw new NotFoundException(`${EncounterCompetition.name}: ${id}`);
    }

    if (updateBadman) {
      const locationChanged = !!locationId && locationId !== encounter.locationId;
      this.logger.log(
        `[adminChangeEncounterDate] encounterId=${encounter.id} date=${date.toISOString()} locationId=${locationId ?? "unchanged"} actor=${user.id}`
      );
      const transaction = await this._sequelize.transaction();
      try {
        const updates: { date: Date; locationId?: string } = { date };
        if (locationChanged) {
          updates.locationId = locationId;
        }
        await encounter.update(updates, { transaction });

        await this.encounterChangeService.resolveProposalsForAdminChange(
          encounter.id,
          date,
          locationId ?? encounter.locationId ?? undefined,
          transaction
        );

        await Logging.create(
          {
            action: LoggingAction.EncounterChanged,
            playerId: user.id,
            meta: {
              encounterId: encounter.id,
              date,
              originalDate: encounter.originalDate,
            },
          },
          { transaction }
        );
        await transaction.commit();
        this.logger.log(`[adminChangeEncounterDate] committed encounterId=${encounter.id}`);
      } catch (e) {
        await transaction.rollback();
        this.logger.error(`[adminChangeEncounterDate] rollback encounterId=${encounter.id}`, e);
        throw e;
      }
      // No notification: Badminton Vlaanderen contacts the clubs itself when it
      // moves an encounter (S5-V18, BAD-423).
    }

    if (updateVisual) {
      await this.syncQueue.add(
        Sync.ChangeDate,
        { encounterId: encounter.id },
        jobOptions(Sync.ChangeDate)
      );
    }

    return encounter;
  }

  @Authorize(globalClaim(Permission.ResyncPoints))
  @Mutation(() => Boolean)
  async recalculateEncounterCompetitionRankingPoints(
    @User() user: Player,
    @Args("encounterId", { type: () => ID }) encounterId: string,
    @Args("systemId", { type: () => ID, nullable: true }) systemId: string
  ): Promise<boolean> {
    // Do transaction
    const transaction = await this._sequelize.transaction();
    try {
      const system = systemId
        ? await this.rankingSystemService.getById(systemId)
        : await this.rankingSystemService.getPrimary();

      if (!system) {
        throw new NotFoundException(`${RankingSystem.name} not found for ${systemId || "primary"}`);
      }

      // find all games
      const enc = await EncounterCompetition.findByPk(encounterId, {
        transaction,
      });

      if (!enc) {
        throw new NotFoundException(`${EncounterCompetition.name}  not found for ${encounterId}`);
      }

      const games = await enc.getGames({ transaction });

      for (const game of games) {
        await this._pointService.createRankingPointforGame(system, game, {
          transaction,
        });
      }

      this.logger.log(`Recalculated ${games.length} ranking points for encounter ${encounterId}`);

      // Commit transaction
      await transaction.commit();

      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  // Logged in; who may change what is decided inside (side, window, game leader).
  @LoggedIn()
  @Mutation(() => Boolean)
  async updateGameLeader(
    @User() user: Player,
    @Args("encounterId") encounterId: string,
    @Args("gameLeaderId") gameLeaderId: string
  ): Promise<boolean> {
    const transaction = await this._sequelize.transaction();
    try {
      const encounter = await EncounterCompetition.findByPk(encounterId, {
        transaction,
        include: [
          { model: Team, as: "home" },
          { model: Team, as: "away" },
        ],
      });

      if (!encounter) {
        throw new NotFoundException(`${EncounterCompetition.name}: ${encounterId}`);
      }

      // The home side appoints the game leader.
      if (!(await this._canManageSide(user, encounter, "home", { bound: false }))) {
        throw new UnauthorizedException(
          `You do not have permission to change the game leader of this encounter`
        );
      }

      await encounter.update({ gameLeaderId }, { transaction }); // Ensure transaction is passed here

      await transaction.commit();
      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  // Logged in; who may change what is decided inside (side, window, game leader).
  @LoggedIn()
  @Mutation(() => Boolean)
  async updateTempTeamCaptain(
    @User() user: Player,
    @Args("encounterId") encounterId: string,
    @Args("data") updateTempTeamCaptainData: updateTempTeamCaptainInput
  ): Promise<boolean> {
    const transaction = await this._sequelize.transaction();
    try {
      const encounter = await EncounterCompetition.findByPk(encounterId, {
        transaction,
        include: [
          { model: Team, as: "home" },
          { model: Team, as: "away" },
        ],
      });

      if (!encounter) {
        throw new NotFoundException(`${EncounterCompetition.name}: ${encounterId}`);
      }

      const sides = this._tempCaptainSides(updateTempTeamCaptainData);
      if (sides.length === 0) {
        throw new BadRequestException(`tempHomeCaptainId or tempAwayCaptainId is required`);
      }

      await this._assertCanManageSides(user, encounter, sides);

      await encounter.update(updateTempTeamCaptainData, { transaction });

      await transaction.commit();
      return true;
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }
  }

  /**
   * Whether the user may manage one side's encounter staff: encounter admins always; that
   * club's result enterers and that team's (temporary) captain before the planned start
   * (C320 art. 75§3, BAD-494); and the game leader, who sets both captains on the encounter
   * form, from the planned start until the end of the result edit window. With `bound` false
   * (appointing the game leader) neither period applies. Expects `home` and `away` to be included.
   */
  private async _canManageSide(
    user: Player,
    encounter: EncounterCompetition,
    side: "home" | "away",
    options: { bound: boolean } = { bound: true }
  ): Promise<boolean> {
    const team = encounter[side];
    const started = options.bound && hasEncounterStarted(encounter);
    const staffIds = [team?.captainId, encounter[tempCaptainKey[side]]];
    const isCaptain = !!user?.id && staffIds.includes(user.id);
    if (isCaptain && !started) {
      return true;
    }

    const isGameLeader = !!user?.id && user.id === encounter.gameLeaderId;
    if (!options.bound && isGameLeader) {
      return true;
    }

    const resultEnterer = forClub(team?.clubId, Permission.EnterResults);
    if (
      await holds(
        user,
        ...(started
          ? [Permission.ChangeAnyEncounter]
          : [Permission.ChangeAnyEncounter, resultEnterer])
      )
    ) {
      return true;
    }

    if (isGameLeader) {
      this._refuseLogged(user, encounter, side, () => assertGameLeaderWindowOpen(encounter));
      return true;
    }

    if (started && (isCaptain || (await holds(user, resultEnterer)))) {
      this._refuseLogged(user, encounter, side, () => assertEncounterNotStarted(encounter));
    }
    return false;
  }

  /** Runs a period check and logs the refusal before rethrowing it. */
  private _refuseLogged(
    user: Player,
    encounter: EncounterCompetition,
    side: "home" | "away",
    check: () => void
  ): void {
    try {
      check();
    } catch (error) {
      this.logger.warn(
        `User ${user.id} refused to change the ${side} captain (team ${encounter[side]?.id}) of encounter ${encounter.id}: ${(error as GraphQLError).extensions?.["code"] ?? (error as Error).message}`
      );
      throw error;
    }
  }

  private _tempCaptainSides(data: { tempHomeCaptainId?: string; tempAwayCaptainId?: string }) {
    return (["home", "away"] as const).filter((side) => data[tempCaptainKey[side]] !== undefined);
  }

  private async _assertCanManageSides(
    user: Player,
    encounter: EncounterCompetition,
    sides: readonly ("home" | "away")[]
  ): Promise<void> {
    for (const side of sides) {
      if (!(await this._canManageSide(user, encounter, side))) {
        throw new UnauthorizedException(
          `You do not have permission to change the ${side} captain of this encounter`
        );
      }
    }
  }

  /**
   * Encounter admins may always change the result. The game leader and the home club may
   * within the result edit window; the away club has no entry right (BV).
   */
  /**
   * Encounter admins may always edit the result; the game leader and the home club's result
   * enterers within the result edit window. Returns whether the caller edits only as the game
   * leader, whose rights end when the encounter is marked finished.
   */
  private async _assertCanEditResult(
    user: Player,
    encounter: EncounterCompetition
  ): Promise<{ onlyAsGameLeader: boolean }> {
    if (await holds(user, Permission.ChangeAnyEncounter)) return { onlyAsGameLeader: false };

    const isGameLeader = user?.id != null && encounter.gameLeaderId === user.id;
    const isClubResultEnterer = await holds(
      user,
      forClub(encounter.home?.clubId, Permission.EnterResults)
    );
    if (!isGameLeader && !isClubResultEnterer) {
      throw new UnauthorizedException(`You do not have permission to edit this encounter`);
    }

    assertResultEditWindowOpen(encounter);
    return { onlyAsGameLeader: !isClubResultEnterer };
  }

  // Logged in; who may change what is decided inside (side, window, game leader).
  @LoggedIn()
  @Mutation(() => EncounterCompetition)
  async updateEncounterCompetition(
    @User() user: Player,
    @Args("encounterId") encounterId: string,
    @Args("data") updateEncounterCompetitionData: updateEncounterCompetitionInput
  ) {
    this.logger.log("Updating encounter record with id:", `${encounterId}`);
    const transaction = await this._sequelize.transaction();
    let result: EncounterCompetition;
    let shouldUpdateToernooiNL: boolean;
    try {
      const encounter = await EncounterCompetition.findByPk(encounterId, {
        transaction,
        include: [
          { model: Team, as: "home" },
          { model: Team, as: "away" },
        ],
      });

      if (!encounter) {
        throw new NotFoundException(`${EncounterCompetition.name}: ${encounterId}`);
      }

      const { onlyAsGameLeader } = await this._assertCanEditResult(user, encounter);
      if (onlyAsGameLeader && updateEncounterCompetitionData.finished === false) {
        try {
          assertEncounterNotFinished(encounter, "it");
        } catch (error) {
          this.logger.warn(
            `Game leader ${user.id} refused to reopen encounter ${encounter.id}: ${ErrorCode.ENCOUNTER_FINISHED}`
          );
          throw error;
        }
      }
      await this._assertCanManageSides(
        user,
        encounter,
        this._tempCaptainSides(updateEncounterCompetitionData)
      );

      // Trigger a toernooi.nl score sync whenever the encounter is finished AND has scores entered,
      // but hasn't been synced yet (scoresSyncedAt is null). Robust against the frontend sending
      // finished + enteredOn in separate mutations.
      const willBeFinished =
        updateEncounterCompetitionData.finished === true ||
        (encounter.finished === true && updateEncounterCompetitionData.finished !== false);

      const willHaveEnteredOn =
        updateEncounterCompetitionData.enteredOn != null || encounter.enteredOn != null;

      const notYetSynced = encounter.scoresSyncedAt == null;

      shouldUpdateToernooiNL = willBeFinished && willHaveEnteredOn && notYetSynced;

      result = await encounter.update(updateEncounterCompetitionData, { transaction });
    } catch (error) {
      this.logger.error(error);
      await transaction.rollback();
      throw error;
    }

    try {
      await transaction.commit();
    } catch (error) {
      this.logger.error(error);
      throw error;
    }

    if (shouldUpdateToernooiNL) {
      await requestResultPush(this.syncQueue, result, this.logger);
    }

    return result.toJSON();
  }

  private async _getLatestEncounterChange(
    encounterId: string,
    options?: Parameters<typeof EncounterChange.findOne>[0]
  ): Promise<EncounterChange | null> {
    return EncounterChange.findOne({
      ...options,
      where: { encounterId },
      // id breaks ties on createdAt, so encounterChange and changeStatus agree.
      order: [
        ["createdAt", "DESC"],
        ["id", "DESC"],
      ],
    });
  }
}
