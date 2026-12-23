import {
  Authorize,
  clubClaim,
  forClub,
  globalClaim,
  holds,
  LoggedIn,
  Permission,
  Public,
  teamClaim,
  User,
} from "@badman/backend-authorization";
import {
  Club,
  EncounterCompetition,
  EntryCompetitionPlayer,
  EntryCompetitionPlayersInputType,
  EventEntry,
  Location,
  Player,
  PlayerWithTeamMembershipType,
  Team,
  TeamNewInput,
  TeamPlayerMembership,
  TeamUpdateInput,
  TeamWithPlayerMembershipType,
} from "@badman/backend-database";
import {
  IndexCalculationInput,
  IndexCalculationService,
  IndexCalculationSuccess,
  isFailure,
} from "@badman/backend-enrollment";
import {
  correctedLevelSources,
  IsUUID,
  mergeBaseLevels,
  SubEventTypeEnum,
  TeamMembershipType,
  TeamPlayerAddedVia,
  LoggingAction,
} from "@badman/utils";
import { BadRequestException, Logger, NotFoundException } from "@nestjs/common";
import { Args, ID, Int, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { GraphQLError } from "graphql";
import { Op, Transaction } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { ErrorCode, ListArgs, assertUUID, hasClubMembership } from "../../utils";
import { TeamAssociationService } from "./team-association.service";
import { TeamResult } from "./team-result.object";
import {
  assertCaptainAndLocationsOfClub,
  assertLinkOfClub,
  badUserInput,
  isClubLocation,
} from "./team-club-fields";
import { assertEnrollmentOpen } from "../event/competition/enrollment-window";
import { AuditService, softDelete } from "@badman/backend-database";

/** edit:team through the role of the team's club (`args.teamId`). */
const TEAM_EDITOR = teamClaim(Permission.EditTeam, (args: { teamId?: string }) =>
  uuidOrUndefined(args.teamId)
);

@Resolver(() => Team)
export class TeamsResolver {
  private readonly logger = new Logger(TeamsResolver.name);

  constructor(
    private _sequelize: Sequelize,
    private readonly indexCalculationService: IndexCalculationService,
    private readonly teamAssociationService: TeamAssociationService
  ) {}

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  /** Logs and throws a GraphQLError for an index-calculation failure. Return type `never` — always throws. */
  private indexFailureToGraphQLError(
    result: { error: { code: string; message: string; playerIds?: string[] } },
    context: { clubId?: string | null; userId?: string | null }
  ): never {
    this.logger.warn({ code: result.error.code, ...context }, result.error.message);
    const code =
      result.error.code === "PLAYER_NOT_FOUND"
        ? ErrorCode.PLAYER_NOT_FOUND
        : ErrorCode.INTERNAL_ERROR;
    throw new GraphQLError(result.error.message, {
      extensions: {
        code,
        ...(result.error.playerIds ? { playerIds: result.error.playerIds } : {}),
      },
    });
  }

  /** Merges a successful index result onto an EventEntry and saves it. */
  private async applyIndexResultToEntry(
    entry: EventEntry,
    result: IndexCalculationSuccess,
    origPlayerMap: Map<string, EntryCompetitionPlayer>,
    transaction: Transaction
  ): Promise<void> {
    const competitionPlayers: EntryCompetitionPlayer[] = result.resolvedPlayers.map((rp) => {
      const orig = origPlayerMap.get(rp.id);
      return {
        id: rp.id,
        gender: rp.gender ?? undefined,
        single: rp.single,
        double: rp.double,
        mix: rp.mix,
        levelSource: { single: "ranking", double: "ranking", mix: "ranking" },
        levelException: orig?.levelException,
        levelExceptionReason: orig?.levelExceptionReason,
        levelExceptionRequested: orig?.levelExceptionRequested,
      };
    });
    entry.meta = {
      ...entry.meta,
      competition: { teamIndex: result.index ?? undefined, players: competitionPlayers },
    };
    await entry.save({ transaction, hooks: false } as Parameters<typeof entry.save>[0]);
  }

  /**
   * Core team-creation logic shared by createTeam and createTeams.
   * Does NOT commit or rollback — the caller owns the transaction.
   */
  private async _createTeamCore(
    newTeamData: TeamNewInput,
    nationalCountsAsMixed: boolean,
    user: Player,
    transaction: Transaction,
    /** Added to a refusal, e.g. the team's `inputIndex` in createTeams. */
    errorExtensions?: Record<string, unknown>
  ): Promise<{
    result: TeamResult;
    indexPayload?: {
      input: IndexCalculationInput;
      entryId: string;
      entry: EventEntry;
      origPlayerMap: Map<string, EntryCompetitionPlayer>;
      clubId: string;
    };
  }> {
    const userId = user?.id ?? null;
    const clubId = newTeamData.clubId ?? "";

    const dbClub = await Club.findByPk(clubId, { transaction });
    if (!dbClub) {
      this.logger.warn({ code: ErrorCode.CLUB_NOT_FOUND, clubId, userId });
      throw new GraphQLError(`Club not found: ${clubId}`, {
        extensions: { code: ErrorCode.CLUB_NOT_FOUND, clubId },
      });
    }

    if (!(await holds(user, forClub(dbClub.id, Permission.EditClub), Permission.EditAnyClub))) {
      this.logger.warn({ code: ErrorCode.PERMISSION_DENIED, clubId: dbClub.id, userId });
      throw new GraphQLError("You do not have permission to create a team for this club.", {
        extensions: { code: ErrorCode.PERMISSION_DENIED, userId, clubId: dbClub.id },
      });
    }

    // Idempotent on (link, season) within the club: the club's own team for the
    // season is returned, also one Badminton Vlaanderen moved to the club. Only
    // a new team checks the link's history, so another club's team is never
    // returned and its link not continued (BAD-482).
    if (newTeamData.link) {
      const existing = await Team.findOne({
        where: { link: newTeamData.link, season: newTeamData.season, clubId: dbClub.id },
        transaction,
      });
      if (existing) {
        return { result: { teamId: existing.id, clubId: dbClub.id, alreadyExisted: true } };
      }
    }

    await assertLinkOfClub({
      link: newTeamData.link,
      clubId: dbClub.id,
      season: newTeamData.season as number,
      allowOtherClubLink: await holds(user, Permission.EditAnyClub),
      errorExtensions,
      transaction,
    });

    await assertCaptainAndLocationsOfClub({
      clubId: dbClub.id,
      season: newTeamData.season as number,
      captain: { field: "captainId", id: newTeamData.captainId },
      locations: PREFERRED_LOCATION_FIELDS.map((field) => ({ field, id: newTeamData[field] })),
      errorExtensions,
      transaction,
    });

    if (!newTeamData.teamNumber) {
      const types = [newTeamData.type];
      if (nationalCountsAsMixed && newTeamData.type === SubEventTypeEnum.MX) {
        types.push(SubEventTypeEnum.NATIONAL);
      }
      const highestNumber = (await Team.max("teamNumber", {
        where: { clubId: dbClub.id, type: { [Op.or]: types }, season: newTeamData.season },
      })) as number;
      newTeamData.teamNumber = highestNumber + 1;
    }

    const { players, entry, ...teamData } = newTeamData;
    const teamDb = await Team.create({ ...(teamData as Team) }, { transaction });
    await teamDb.setClub(dbClub, { transaction });

    if (players) {
      this.logger.debug(`Adding players to team ${teamDb.name}`);
      const dbPlayers = await Player.findAll({
        where: { id: players.map((p) => p.id) },
        transaction,
      });
      // A player is on the list once (unique per team and player, BAD-497).
      const uniquePlayers = [...new Map(players.map((p) => [p.id, p])).values()];
      await Promise.all(
        uniquePlayers.map(async (player) => {
          const dbPlayer = dbPlayers.find((p) => p.id === player.id);
          if (!dbPlayer) {
            this.logger.warn({
              code: ErrorCode.PLAYER_NOT_FOUND,
              playerId: player.id,
              clubId: dbClub.id,
              userId,
            });
            throw new GraphQLError(`Player not found: ${player.id}`, {
              extensions: { code: ErrorCode.PLAYER_NOT_FOUND, playerId: player.id },
            });
          }
          await teamDb.addPlayer(dbPlayer, {
            // One list per team: regular/backup is no longer asked (S1-V6, BAD-497).
            through: { addedVia: TeamPlayerAddedVia.MANUAL, start: new Date() },
            transaction,
          });
        })
      );
    }

    if (entry) {
      this.logger.debug(`Adding entry to team ${teamDb.name}`);
      const [dbEntry] = await EventEntry.findOrCreate({
        where: { teamId: teamDb.id, subEventId: entry.subEventId, entryType: "competition" },
        defaults: { ...(entry as EventEntry) },
        transaction,
        hooks: false,
      });

      if (entry?.meta?.competition?.players) {
        const playerIds = (entry.meta.competition.players.map((p) => p.id) || []) as string[];
        const origPlayerMap = new Map(
          entry.meta.competition.players.map((p) => [p.id as string, p as EntryCompetitionPlayer])
        );
        return {
          result: { teamId: teamDb.id, clubId: dbClub.id, alreadyExisted: false },
          indexPayload: {
            input: {
              key: dbEntry.id!,
              type: teamDb.type,
              subEventCompetitionId: entry.subEventId,
              players: playerIds.map((id) => ({ id })),
            },
            entryId: dbEntry.id!,
            entry: dbEntry,
            origPlayerMap,
            clubId: dbClub.id,
          },
        };
      }
    }

    return { result: { teamId: teamDb.id, clubId: dbClub.id, alreadyExisted: false } };
  }

  @Public()
  @Query(() => Team)
  async team(@Args("id", { type: () => ID }) id: string): Promise<Team> {
    const team = IsUUID(id)
      ? await Team.findByPk(id)
      : await Team.findOne({
          where: {
            slug: id,
          },
        });

    if (!team) {
      throw new NotFoundException(id);
    }
    return team;
  }

  @Public()
  @Query(() => [Team])
  async teams(@Args() listArgs: ListArgs): Promise<Team[]> {
    const args = ListArgs.toFindOptions(listArgs);
    return Team.findAll(args);
  }

  @Public()
  @ResolveField(() => [PlayerWithTeamMembershipType])
  async players(@Parent() team: Team, @Args() listArgs: ListArgs) {
    // When no list args are supplied (the common GetClubTeams case) we batch
    // all per-team Player lookups across the request into a single query via
    // TeamAssociationService. When filters/pagination are supplied we fall
    // back to the per-team association call so the args take effect.
    const hasFilters = !!(listArgs.where || listArgs.take || listArgs.skip || listArgs.order);
    if (!hasFilters) {
      return this.teamAssociationService.getPlayers(team);
    }
    return team.getPlayers(ListArgs.toFindOptions(listArgs));
  }

  @Public()
  @ResolveField(() => String)
  async phone(@User() user: Player, @Parent() team: Team) {
    if (!(await mayViewTeamContact(user, team))) {
      return null;
    }

    return team.phone;
  }

  @Public()
  @ResolveField(() => String)
  async abbreviation(@User() user: Player, @Parent() team: Team) {
    if (team.abbreviation) {
      return team.abbreviation;
    }

    // if the team does not have an abbreviation, generate one
    await Team.generateAbbreviation(team);
    await team.save();

    return team.abbreviation;
  }

  @Public()
  @ResolveField(() => String)
  async email(@User() user: Player, @Parent() team: Team) {
    if (!(await mayViewTeamContact(user, team))) {
      return null;
    }

    return team.email;
  }

  @Public()
  @ResolveField(() => EventEntry, { nullable: true })
  async entry(@Parent() team: Team): Promise<EventEntry | null> {
    // Delegates to TeamAssociationService which:
    //   1. Batches all per-team EventEntry lookups in a request into one
    //      `EventEntry.findAll({ teamId: Op.in([...]) })`.
    //   2. Groups results by teamId and preserves the existing fallback
    //      logic: prefer an entry with a `drawId` (federation sync has
    //      pinned the team to a draw); otherwise fall back to any entry
    //      for the team (covers freshly-enrolled teams with drawId=NULL).
    //      See team-association.service.ts:loadEntriesByTeamIds.
    return this.teamAssociationService.getEntry(team);
  }

  @Public()
  @ResolveField(() => Location)
  async locations(@Parent() team: Team): Promise<Location | null> {
    return this.teamAssociationService.getPrefferedLocation(team);
  }

  @Public()
  @ResolveField(() => Player)
  async captain(@Parent() team: Team): Promise<Player | null> {
    return this.teamAssociationService.getCaptain(team);
  }

  @Public()
  @ResolveField(() => Club)
  async club(@Parent() team: Team): Promise<Club | null> {
    return this.teamAssociationService.getClub(team);
  }

  // Object

  @Authorize(
    clubClaim(Permission.EditClub, (args: { clubId?: string }) => args.clubId),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => Boolean)
  async deleteTeams(
    @Args("clubId", { type: () => ID }) clubId: string,
    @Args("season", { type: () => Int }) season: number,
    @User() user: Player
  ): Promise<boolean> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbClub = await Club.findByPk(clubId, { transaction });

      if (!dbClub) {
        throw new NotFoundException(`${Club.name}: ${clubId}`);
      }

      const teams = await Team.findAll({
        attributes: ["id", "name", "clubId", "season"],
        where: { clubId, season },
        transaction,
      });

      // Soft delete (BAD-475): encounters and memberships of the teams stay. The entries of a
      // team without encounters are withdrawn; those of a team with encounters are history.
      await softDelete(
        "Team",
        teams.map((t) => t.id),
        user.id,
        transaction
      );
      await this._withdrawEntriesWithoutHistory(teams, user.id, transaction);

      await AuditService.recordMany(
        teams.map((team) => ({
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Team" as const,
          id: team.id,
          before: { name: team.name, clubId: team.clubId, season: team.season },
        })),
        transaction
      );

      await transaction.commit();
      return true;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  // Logged in; the club permission is checked per team after the club is
  // found, so the CLUB_NOT_FOUND / PERMISSION_DENIED contract stays.
  @LoggedIn()
  @Mutation(() => TeamResult, {
    description:
      "Create a team for a club. Idempotent on (link, season): when the club already has a team for that pair, returns success with alreadyExisted: true and no writes. To update an existing team, use updateTeam. Failures surface as GraphQLError with a stable extensions.code (ENROLLMENT_CLOSED, CLUB_NOT_FOUND, PERMISSION_DENIED, PLAYER_NOT_FOUND, RANKING_NOT_FOUND, BAD_USER_INPUT, INTERNAL_ERROR). BAD_USER_INPUT names the field: a captain without a confirmed membership of the club (captainId), a preferred location of another club (prefferedLocationId, prefferedLocation2Id), or a link of another club's team (link; only edit-any:club may continue another club's link from an earlier season). Only Badminton Vlaanderen can create teams outside the enrollment period.",
  })
  async createTeam(
    @Args("data") newTeamData: TeamNewInput,
    @Args("nationalCountsAsMixed", { type: () => Boolean })
    nationalCountsAsMixed: boolean,
    @User() user: Player
  ): Promise<TeamResult> {
    const userId = user?.id ?? null;
    const clubId = newTeamData.clubId ?? "";

    try {
      assertUUID(clubId, "clubId", { userId });
    } catch (e) {
      this.logger.warn({ code: ErrorCode.BAD_USER_INPUT, field: "clubId", value: clubId, userId });
      throw e;
    }

    await assertEnrollmentOpen(user);

    const transaction = await this._sequelize.transaction();
    try {
      const core = await this._createTeamCore(
        newTeamData,
        nationalCountsAsMixed,
        user,
        transaction
      );
      if (core.indexPayload) {
        const [calcResult] = await this.indexCalculationService.calculate(
          [core.indexPayload.input],
          { transaction, caller: "TeamsResolver.createTeam" }
        );
        if (isFailure(calcResult)) {
          this.indexFailureToGraphQLError(calcResult, { clubId: core.indexPayload.clubId, userId });
        }
        await this.applyIndexResultToEntry(
          core.indexPayload.entry,
          calcResult as IndexCalculationSuccess,
          core.indexPayload.origPlayerMap,
          transaction
        );
      }

      await transaction.commit();
      return core.result;
    } catch (e) {
      await transaction.rollback();
      if (e instanceof GraphQLError) throw e;
      this.logger.error(
        { code: ErrorCode.INTERNAL_ERROR, clubId, userId },
        e instanceof Error ? e.stack : String(e)
      );
      throw new GraphQLError("Internal error.", { extensions: { code: ErrorCode.INTERNAL_ERROR } });
    }
  }

  @LoggedIn()
  @Mutation(() => [TeamResult], {
    description:
      "Create several teams in one transaction, with the same rules as createTeam. Only Badminton Vlaanderen can create teams outside the enrollment period (ENROLLMENT_CLOSED).",
  })
  async createTeams(
    @Args("data", {
      type: () => [TeamNewInput],
    })
    newTeamData: TeamNewInput[],
    @Args("nationalCountsAsMixed", { type: () => Boolean })
    nationalCountsAsMixed: boolean,
    @User() user: Player
  ): Promise<TeamResult[]> {
    const userId = user?.id ?? null;

    // Validate each team's clubId before entering the loop — fail fast on the first invalid entry
    for (const team of newTeamData) {
      const clubId = team.clubId ?? "";
      try {
        assertUUID(clubId, "clubId", { userId });
      } catch (e) {
        this.logger.warn({
          code: ErrorCode.BAD_USER_INPUT,
          field: "clubId",
          value: clubId,
          userId,
        });
        throw e;
      }
    }

    await assertEnrollmentOpen(user);

    const transaction = await this._sequelize.transaction();
    try {
      const cores: Awaited<ReturnType<typeof this._createTeamCore>>[] = [];

      // Sequential — NOT parallel. Team number auto-assignment uses Team.max + 1
      // which is non-atomic; concurrent calls produce duplicate team numbers.
      // A refusal names the team by its position in the caller's input.
      const ordered = newTeamData
        .map((team, inputIndex) => ({ team, inputIndex }))
        .sort(({ team: a }, { team: b }) => {
          if (a.type === SubEventTypeEnum.MX && b.type === SubEventTypeEnum.NATIONAL) return 1;
          if (a.type === SubEventTypeEnum.NATIONAL && b.type === SubEventTypeEnum.MX) return -1;
          if (a.type === b.type) return (a.teamNumber ?? 0) - (b.teamNumber ?? 0);
          return (a.type ?? a.name ?? "").localeCompare(b.type ?? b.name ?? "");
        });
      for (const { team, inputIndex } of ordered) {
        this.logger.debug(`Creating team ${team.name}`);
        cores.push(
          await this._createTeamCore(team, nationalCountsAsMixed, user, transaction, {
            inputIndex,
          })
        );
      }

      const payloads = cores.flatMap((c) => (c.indexPayload ? [c.indexPayload] : []));
      if (payloads.length > 0) {
        const calcResults = await this.indexCalculationService.calculate(
          payloads.map((p) => p.input),
          { transaction, caller: "TeamsResolver.createTeams" }
        );
        for (const r of calcResults) {
          if (isFailure(r)) {
            const payload = payloads.find((p) => p.entryId === r.key);
            this.indexFailureToGraphQLError(r, { clubId: payload?.clubId, userId });
          }
          const payload = payloads.find((p) => p.entryId === r.key)!;
          await this.applyIndexResultToEntry(
            payload.entry,
            r as IndexCalculationSuccess,
            payload.origPlayerMap,
            transaction
          );
        }
      }

      await transaction.commit();
      return cores.map((c) => c.result);
    } catch (e) {
      await transaction.rollback();
      if (e instanceof GraphQLError) throw e;
      this.logger.error(
        { code: ErrorCode.INTERNAL_ERROR, userId },
        e instanceof Error ? e.stack : String(e)
      );
      throw new GraphQLError("Internal error.", { extensions: { code: ErrorCode.INTERNAL_ERROR } });
    }
  }

  @Authorize(teamClaim(Permission.EditClub, teamOfData), globalClaim(Permission.EditAnyClub))
  @Mutation(() => Team)
  async updateTeam(
    @Args("data") updateTeamData: TeamUpdateInput,
    @User() user: Player
  ): Promise<Team> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbTeam = await Team.findByPk(updateTeamData.id, {
        include: [{ model: Club }, { model: Player, as: "players" }],
        transaction,
      });

      if (!dbTeam) {
        throw new NotFoundException(`${Team.name}: ${updateTeamData.id}`);
      }

      // `entry` is not written here; enrollments have their own mutations.
      const { players, entry: _entry, ...input } = updateTeamData;
      const changes = await this.teamChangesToWrite(user, dbTeam, input, transaction);

      if (players) {
        const playerIds = players.map((p) => p.id);

        const currentPlayers = await dbTeam.getPlayers({ transaction });
        const currentPlayerIds = currentPlayers.map((p) => p.id);

        const playersToAdd = playerIds.filter((id) => !currentPlayerIds.includes(id));
        const playersToRemove = currentPlayerIds.filter((id) => !playerIds.includes(id));

        if (playersToRemove.length > 0) {
          const removePlayers = await Player.findAll({
            where: { id: playersToRemove },
            transaction,
          });
          await dbTeam.removePlayers(removePlayers, { transaction });
          // Same audit entry as removePlayerFromTeam (BAD-473).
          await AuditService.recordMany(
            removePlayers.map((player) => ({
              action: LoggingAction.RecordDeleted,
              actorId: user.id,
              entity: "Team" as const,
              id: dbTeam.id,
              before: { playerId: player.id },
            })),
            transaction
          );
        }

        if (playersToAdd.length > 0) {
          const addPlayers = await Player.findAll({
            where: { id: playersToAdd },
            transaction,
          });
          await dbTeam.addPlayers(addPlayers, {
            through: { addedVia: TeamPlayerAddedVia.MANUAL, start: new Date() },
            transaction,
          });
        }
      }

      await dbTeam.update(changes, { transaction });

      await transaction.commit();
      return dbTeam;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  /** Moves a team to another club (BAD-469). Global club admins only. */
  @Authorize(globalClaim(Permission.EditAnyClub))
  @Mutation(() => Team)
  async moveTeamToClub(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("clubId", { type: () => ID }) clubId: string
  ): Promise<Team> {
    assertUUID(teamId, "teamId");
    assertUUID(clubId, "clubId");

    const transaction = await this._sequelize.transaction();
    try {
      const team = await Team.findByPk(teamId, { transaction });
      if (!team) {
        throw new NotFoundException(`${Team.name}: ${teamId}`);
      }
      await assertClubExists(clubId, transaction);

      if (team.clubId !== clubId) {
        // The captain and the preferred locations belong to the old club.
        const changes: Partial<Team> = { clubId };
        if (
          team.captainId &&
          !(await hasClubMembership(team.captainId, clubId, { season: team.season, transaction }))
        ) {
          changes.captainId = null as unknown as string;
        }
        for (const field of PREFERRED_LOCATION_FIELDS) {
          const locationId = team[field];
          if (locationId && !(await isClubLocation(locationId, clubId, transaction))) {
            changes[field] = null as unknown as string;
          }
        }
        await team.update(changes, { transaction });
      }

      await transaction.commit();
      return team;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  /**
   * Sets the team captain (BAD-469). The player must have a confirmed
   * membership of the team's club that has not ended.
   */
  @Authorize(
    teamClaim(Permission.EditClub, (args: { teamId?: string }) => uuidOrUndefined(args.teamId)),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => Team)
  async setTeamCaptain(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("playerId", { type: () => ID }) playerId: string
  ): Promise<Team> {
    assertUUID(teamId, "teamId");
    assertUUID(playerId, "playerId");

    const transaction = await this._sequelize.transaction();
    try {
      const team = await Team.findByPk(teamId, { transaction });
      if (!team) {
        throw new NotFoundException(`${Team.name}: ${teamId}`);
      }
      await assertCaptainAndLocationsOfClub({
        clubId: team.clubId,
        season: team.season,
        captain: { field: "playerId", id: playerId },
        transaction,
      });
      await team.update({ captainId: playerId }, { transaction });
      await transaction.commit();
      return team;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  /**
   * The columns an update writes, after checking the fields that tie a team to
   * a club: moving needs a global club admin, a new captain must be a member of
   * the club, and a new preferred location must be one of the club's. Values
   * equal to the stored ones are not a change. On a move, a captain or location
   * that was sent back unchanged but does not belong to the new club is
   * dropped, as `moveTeamToClub` does.
   */
  private async teamChangesToWrite(
    user: Player,
    team: Team,
    input: Omit<TeamUpdateInput, "players" | "entry">,
    transaction: Transaction
  ) {
    const changes: Record<string, unknown> = { ...input };
    let clubId = team.clubId;
    let moves = false;
    if (input.clubId !== undefined && input.clubId !== team.clubId) {
      if (!input.clubId || !IsUUID(input.clubId)) {
        throw badUserInput("clubId must be a club id", "clubId");
      }
      if (!(await holds(user, Permission.EditAnyClub))) {
        throw badUserInput("Moving a team to another club needs edit-any:club", "clubId");
      }
      await assertClubExists(input.clubId, transaction);
      clubId = input.clubId;
      moves = true;
    }

    if (input.captainId && input.captainId !== team.captainId) {
      await assertCaptainAndLocationsOfClub({
        clubId,
        season: team.season,
        captain: { field: "captainId", id: input.captainId },
        transaction,
      });
    } else if (moves && team.captainId && input.captainId !== null) {
      const member = await hasClubMembership(team.captainId, clubId as string, {
        season: team.season,
        transaction,
      });
      if (!member) {
        changes["captainId"] = null;
      }
    }

    for (const field of PREFERRED_LOCATION_FIELDS) {
      const locationId = input[field];
      if (locationId && locationId !== team[field]) {
        await assertCaptainAndLocationsOfClub({
          clubId,
          season: team.season,
          locations: [{ field, id: locationId }],
          transaction,
        });
      } else if (moves && team[field] && locationId !== null) {
        if (!(await isClubLocation(team[field] as string, clubId, transaction))) {
          changes[field] = null;
        }
      }
    }

    return changes as Partial<Team>;
  }

  /**
   * An entry is the team's enrollment in a sub-event. Deleting a team that played no encounter
   * withdraws it, as the old cascade did: its entries are removed, each recorded as a link row
   * (RecordDeleted on the team, the entry's keys in `before`). A team with encounters keeps its
   * entries: the draw and standings it played in are history (BAD-475).
   */
  private async _withdrawEntriesWithoutHistory(
    teams: Team[],
    actorId: string,
    transaction: Transaction
  ): Promise<void> {
    const teamIds = teams.map((t) => t.id);
    if (teamIds.length === 0) return;

    const encounters = await EncounterCompetition.findAll({
      attributes: ["homeTeamId", "awayTeamId"],
      where: { [Op.or]: [{ homeTeamId: teamIds }, { awayTeamId: teamIds }] },
      transaction,
    });
    const withHistory = new Set(encounters.flatMap((e) => [e.homeTeamId, e.awayTeamId]));
    const withdrawn = teamIds.filter((id) => !withHistory.has(id));
    if (withdrawn.length === 0) return;

    const entries = await EventEntry.findAll({
      attributes: ["id", "teamId", "subEventId", "drawId", "entryType"],
      where: { teamId: withdrawn },
      transaction,
    });
    if (entries.length === 0) return;

    await EventEntry.destroy({ where: { id: entries.map((e) => e.id) }, transaction });
    await AuditService.recordMany(
      entries.map((entry) => ({
        action: LoggingAction.RecordDeleted,
        actorId,
        entity: "Team" as const,
        id: entry.teamId as string,
        before: {
          entryId: entry.id,
          subEventId: entry.subEventId ?? null,
          drawId: entry.drawId ?? null,
          entryType: entry.entryType ?? null,
        },
      })),
      transaction
    );
  }

  @Authorize(
    teamClaim(Permission.EditClub, (args: { id?: string }) => uuidOrUndefined(args.id)),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => Boolean)
  async deleteTeam(
    @Args("id", { type: () => ID }) id: number,
    @User() user: Player
  ): Promise<boolean> {
    const transaction = await this._sequelize.transaction();
    try {
      const dbTeam = await Team.findByPk(id, { transaction });

      if (!dbTeam) {
        throw new NotFoundException(`${Team.name}: ${id}`);
      }

      // Soft delete (BAD-475): the team's encounters and memberships stay. Its entries are
      // withdrawn when it has no encounters, and stay as history when it has.
      await softDelete("Team", [dbTeam.id], user.id, transaction);
      await this._withdrawEntriesWithoutHistory([dbTeam], user.id, transaction);
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Team",
          id: dbTeam.id,
          before: { name: dbTeam.name, clubId: dbTeam.clubId, season: dbTeam.season },
        },
        transaction
      );

      await transaction.commit();
      return true;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  // Adding / removing links
  @Authorize(TEAM_EDITOR, globalClaim(Permission.EditAnyClub))
  @Mutation(() => Team)
  async addPlayerFromTeam(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("playerId", { type: () => ID }) playerId: string
  ) {
    const team = await Team.findByPk(teamId);

    if (!team) {
      throw new NotFoundException(`Team ${teamId}`);
    }

    const player = await Player.findByPk(playerId);
    if (!player) {
      throw new NotFoundException(playerId);
    }

    // A player already on the list (e.g. through a line-up) stays from their first day: only
    // how they joined changes, so a line-up change no longer takes them off (BAD-497).
    const [updated] = await TeamPlayerMembership.update(
      { addedVia: TeamPlayerAddedVia.MANUAL, end: null as unknown as Date },
      { where: { teamId: team.id, playerId: player.id } }
    );
    if (updated === 0) {
      await team.addPlayer(player, {
        through: { addedVia: TeamPlayerAddedVia.MANUAL, start: new Date() },
      });
    }

    return team;
  }

  @Authorize(TEAM_EDITOR, globalClaim(Permission.EditAnyClub))
  @Mutation(() => Team)
  async removePlayerFromTeam(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("playerId", { type: () => ID }) playerId: string,
    @User() user: Player
  ) {
    const team = await Team.findByPk(teamId);

    if (!team) {
      throw new NotFoundException(`${Team.name}: ${teamId}`);
    }
    const player = await Player.findByPk(playerId);
    if (!player) {
      throw new NotFoundException(`${Player.name}: ${playerId}`);
    }

    const transaction = await this._sequelize.transaction();
    try {
      await team.removePlayer(player, { transaction });
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Team",
          id: team.id,
          before: { playerId: player.id },
        },
        transaction
      );
      await transaction.commit();
    } catch (e) {
      await transaction.rollback();
      throw e;
    }
    return team;
  }

  @Authorize(globalClaim(Permission.ChangeBaseTeam), globalClaim(Permission.EditAnyClub))
  @Mutation(() => EventEntry)
  async removeBasePlayerForSubEvent(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("playerId", { type: () => ID }) playerId: string,
    @Args("subEventId", { type: () => ID }) subEventId: string
  ) {
    const transaction = await this._sequelize.transaction();
    try {
      const team = await Team.findByPk(teamId);

      if (!team) {
        throw new NotFoundException(`${Team.name}: ${teamId}`);
      }

      const player = await Player.findByPk(playerId);
      if (!player) {
        throw new NotFoundException(`${Player.name}: ${playerId}`);
      }

      const entry = await EventEntry.findOne({
        where: {
          teamId: teamId,
          subEventId,
        },
        transaction,
      });
      if (!entry) {
        throw new NotFoundException(`${EventEntry.name}: Team: ${teamId}, SubEvent: ${subEventId}`);
      }

      const meta = entry.meta;
      const removedPlayer = meta?.competition?.players.filter((p) => p.id === playerId)[0];
      if (!removedPlayer) {
        throw new BadRequestException("Player not part of base?");
      }

      if (!meta?.competition?.players) {
        throw new BadRequestException("No players in base?");
      }

      meta.competition.players = meta?.competition?.players.filter((p) => p.id !== playerId);

      entry.meta = meta;
      entry.changed("meta", true);

      await entry.save({ transaction });

      await transaction.commit();
      return entry;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  @Authorize(globalClaim(Permission.ChangeBaseTeam), globalClaim(Permission.EditAnyClub))
  @Mutation(() => EventEntry)
  async addBasePlayerForSubEvent(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("playerId", { type: () => ID }) playerId: string,
    @Args("subEventId", { type: () => ID }) subEventId: string
  ) {
    const transaction = await this._sequelize.transaction();
    try {
      const team = await Team.findByPk(teamId);

      if (!team) {
        throw new NotFoundException(`${Team.name}: ${teamId}`);
      }

      const player = await Player.findByPk(playerId);
      if (!player) {
        throw new NotFoundException(`${Player.name}: ${playerId}`);
      }

      const entry = await EventEntry.findOne({
        where: {
          teamId: teamId,
          subEventId,
        },
        transaction,
      });
      if (!entry) {
        throw new NotFoundException(`${EventEntry.name}: Team: ${teamId}, SubEvent: ${subEventId}`);
      }

      // create meta if not exists
      if (!entry.meta) {
        entry.meta = {
          competition: {
            teamIndex: -1,
            players: [],
          },
        };
      }

      entry.meta?.competition?.players.push({
        id: player.id,
        single: -1,
        double: -1,
        mix: -1,
        gender: player.gender,
      });

      entry.changed("meta", true);
      await entry.save({ transaction });

      await transaction.commit();

      return entry;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  @Authorize(globalClaim(Permission.ChangeBaseTeam), globalClaim(Permission.EditAnyClub))
  @Mutation(() => EventEntry)
  async updatePlayerMetaForSubEvent(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("subEventId", { type: () => ID }) subEventId: string,
    @Args("player", { type: () => EntryCompetitionPlayersInputType })
    playerCompetition: EntryCompetitionPlayersInputType
  ) {
    const transaction = await this._sequelize.transaction();
    try {
      const team = await Team.findByPk(teamId);

      if (!team) {
        throw new NotFoundException(`${Team.name}: ${teamId}`);
      }

      if (!playerCompetition.id) {
        throw new BadRequestException("player.id is required");
      }

      const player = await Player.findByPk(playerCompetition.id);
      if (!player) {
        throw new NotFoundException(`${Player.name}: ${playerCompetition.id}`);
      }

      const entry = await EventEntry.findOne({
        where: {
          teamId: teamId,
          subEventId,
        },
        transaction,
      });
      if (!entry) {
        throw new NotFoundException(`${EventEntry.name}: Team: ${teamId}, SubEvent: ${subEventId}`);
      }

      if (!entry.meta?.competition?.players) {
        throw new BadRequestException("No players in base?");
      }

      const currentPlayer = entry.meta.competition.players.find(
        (p) => p.id === playerCompetition.id
      );
      if (!currentPlayer) {
        throw new BadRequestException("Player not part of base?");
      }

      // Update the current player with the new values. A level changed here
      // is a correction: it stays when the team changes later (BAD-401,
      // S2-V18). Levels saved unchanged keep their source.
      const updatedPlayer: EntryCompetitionPlayer = {
        ...currentPlayer,
        ...playerCompetition,
        levelSource: correctedLevelSources(currentPlayer, playerCompetition),
      };

      // update the player in the meta
      entry.meta.competition.players = entry.meta.competition.players.map((p) =>
        p.id === playerCompetition.id ? updatedPlayer : p
      );

      if (!team.type) {
        throw new BadRequestException(`Team ${teamId} has no type set`);
      }

      // Fill a -1 from the enrollment ranking and recalculate the team index,
      // keeping the corrections (BAD-401). When the lookup fails (for example
      // a base player that no longer exists) the stored levels stay and the
      // index is calculated from them, so the correction still saves.
      const players = entry.meta.competition.players;
      const lookup = await this.indexCalculationService.calculateOne(
        {
          key: entry.id as string,
          type: team.type,
          subEventCompetitionId: subEventId,
          players: players.flatMap((p) => (p.id ? [{ id: p.id }] : [])),
        },
        { transaction, caller: "TeamsResolver.updatePlayerMetaForSubEvent" }
      );
      if (isFailure(lookup)) {
        this.logger.warn(
          `updatePlayerMetaForSubEvent: no enrollment levels for entry ${entry.id} (${lookup.error.code}); keeping the stored levels`
        );
      }
      const merged = mergeBaseLevels(
        team.type as SubEventTypeEnum,
        players,
        isFailure(lookup) ? new Map() : new Map(lookup.resolvedPlayers.map((p) => [p.id, p]))
      );

      entry.meta = {
        ...entry.meta,
        competition: { players: merged.players, teamIndex: merged.teamIndex ?? undefined },
      };
      entry.changed("meta", true);

      this.logger.debug(
        `updatePlayerMetaForSubEvent: saving entry ${entry.id} with player ${playerCompetition.id} → single=${updatedPlayer.single} double=${updatedPlayer.double} mix=${updatedPlayer.mix} teamIndex=${merged.teamIndex}`
      );

      // hooks: false — the levels and the index are calculated above.
      await entry.save({ transaction, hooks: false });

      await transaction.commit();
      this.logger.log(
        `updatePlayerMetaForSubEvent: committed entry ${entry.id} for player ${playerCompetition.id}`
      );
      return entry;
    } catch (e) {
      this.logger.warn("rollback", e);
      await transaction.rollback();
      throw e;
    }
  }

  @Authorize(TEAM_EDITOR, globalClaim(Permission.EditAnyClub))
  @Mutation(() => Team)
  async removeLocationFromTeam(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("locationId", { type: () => ID }) locationId: string,
    @User() user: Player
  ) {
    const team = await Team.findByPk(teamId);

    if (!team) {
      throw new NotFoundException(`${Team.name}: ${teamId}`);
    }
    const location = await Location.findByPk(locationId);
    if (!location) {
      throw new NotFoundException(`${Location.name}: ${locationId}`);
    }

    const transaction = await this._sequelize.transaction();
    try {
      const prefferedLocationId = team.prefferedLocationId;
      await team.setPrefferedLocation(undefined, { transaction });
      await AuditService.record(
        {
          action: LoggingAction.RecordDeleted,
          actorId: user.id,
          entity: "Team",
          id: team.id,
          before: { prefferedLocationId },
        },
        transaction
      );
      await transaction.commit();
    } catch (e) {
      await transaction.rollback();
      throw e;
    }

    return team;
  }

  @Authorize(
    teamClaim(Permission.EditTeam, (args: { teamId?: string }) => uuidOrUndefined(args.teamId)),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => Team)
  async addLocationFromTeam(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("locationId", { type: () => ID }) locationId: string
  ) {
    const team = await Team.findByPk(teamId);

    if (!team) {
      throw new NotFoundException(`${Team.name}: ${teamId}`);
    }

    const location = IsUUID(locationId) ? await Location.findByPk(locationId) : null;
    if (!location) {
      throw new NotFoundException(`${Location.name}: ${locationId}`);
    }
    if (location.clubId !== team.clubId) {
      throw badUserInput("The location must belong to the team's club", "locationId");
    }

    await team.setPrefferedLocation(location);

    return team;
  }

  @Authorize(
    teamClaim(Permission.EditTeam, (args: { teamId?: string }) => uuidOrUndefined(args.teamId)),
    globalClaim(Permission.EditAnyClub)
  )
  @Mutation(() => PlayerWithTeamMembershipType, {
    deprecationReason:
      "There is one player list per team; regular and backup are no longer told apart (BAD-497).",
  })
  async updateTeamPlayerMembership(
    @Args("teamId", { type: () => ID }) teamId: string,
    @Args("playerId", { type: () => ID }) playerId: string,
    @Args("membershipType", { type: () => String })
    membershipType: TeamMembershipType
  ) {
    const team = await Team.findByPk(teamId);

    if (!team) {
      throw new NotFoundException(`${Team.name}: ${teamId}`);
    }

    const player = await Player.findByPk(playerId);

    if (!player) {
      throw new NotFoundException(`${Player.name}: ${playerId}`);
    }

    const membership = await TeamPlayerMembership.findOne({
      where: {
        teamId,
        playerId,
      },
    });

    if (!membership) {
      throw new NotFoundException(
        `${TeamPlayerMembership.name}: Team: ${teamId}, Player: ${playerId}`
      );
    }

    membership.membershipType = membershipType;
    await membership.save();
    return membership;
  }
}

const PREFERRED_LOCATION_FIELDS = ["prefferedLocationId", "prefferedLocation2Id"] as const;

/** Whether the caller may see a team's phone and email. */
function mayViewTeamContact(user: Player, team: Team) {
  return holds(user, Permission.DetailsAnyTeam, forClub(team.clubId, Permission.DetailsTeam));
}

function uuidOrUndefined(id?: string) {
  return id && IsUUID(id) ? id : undefined;
}

function teamOfData(args: { data?: { id?: string } }) {
  return uuidOrUndefined(args.data?.id);
}

async function assertClubExists(clubId: string, transaction?: Transaction) {
  if (!(await Club.findByPk(clubId, { attributes: ["id"], transaction }))) {
    throw new GraphQLError("Club not found", {
      extensions: { code: ErrorCode.CLUB_NOT_FOUND, clubId },
    });
  }
}

@Resolver(() => TeamWithPlayerMembershipType)
export class TeamPlayerResolver extends TeamsResolver {
  @Public()
  @ResolveField(() => TeamPlayerMembership, { nullable: true })
  async clubMembership(
    @Parent() team: Team & { TeamPlayerMembership: TeamPlayerMembership }
  ): Promise<TeamPlayerMembership> {
    return team.TeamPlayerMembership;
  }
}
