import { AssemblyInput, AssemblyOutput, AssemblyValidationService } from "@badman/backend-assembly";
import { forClub, holds, LoggedIn, Permission, Public, User } from "@badman/backend-authorization";
import {
  Assembly,
  AssemblyData,
  EncounterCompetition,
  Player,
  PlayerRankingType,
  RankingSystem,
  Team,
} from "@badman/backend-database";
import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import { RankingSystemService } from "@badman/backend-ranking";
import {
  competitionLevels,
  hasEncounterStarted,
  IsUUID,
  lineUpOrderRankingDate,
  sortPlayers,
} from "@badman/utils";
import {
  BadRequestException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import { GraphQLError } from "graphql";
import { Sequelize } from "sequelize-typescript";
import { badUserInput } from "../../../utils/bad-user-input";
import { ErrorCode } from "../../../utils/error-codes";
import { ENCOUNTER_ATTRIBUTES, getLineupAccess, getOwnSideAccess } from "./lineup-visibility";
import { assertEncounterNotStarted, assertGameLeaderWindowOpen } from "./result-edit-window";
import { syncTeamPlayersFromLineUp } from "../../team/team-player-list";
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";

@Resolver(() => AssemblyOutput)
export class AssemblyResolver {
  private readonly logger = new Logger(AssemblyResolver.name);
  constructor(
    private assemblyService: AssemblyValidationService,
    private readonly rankingSystemService: RankingSystemService,
    private readonly encounterGamesService: EncounterGamesGenerationService,
    private readonly _sequelize: Sequelize
  ) {}

  @Public()
  @Query(() => AssemblyOutput, {
    description: `Validate the assembly\n\r**note**: the levels are the ones from may!`,
  })
  async validateAssembly(
    @User() user: Player,
    @Args("assembly") assembly: AssemblyInput
  ): Promise<AssemblyOutput> {
    return this.assemblyService.validate(
      assembly,
      { playerId: user.id, teamId: assembly.teamId },
      await this._otherLineUpReads(user, assembly)
    );
  }

  /**
   * Which other saved line-ups the checks may read for this caller, under the line-up
   * visibility rule (docs/lineup-visibility-rules.md). The club's other line-ups that day only
   * when the caller is on the team's own side for an encounter of the team (BAD-454); the
   * opponent's, for pairs that would meet twice (BAD-461), only when the caller may also see
   * that line-up, so from the planned start (BAD-470). The check still runs without them.
   */
  private async _otherLineUpReads(
    user: Player,
    assembly: AssemblyInput
  ): Promise<{ readOtherLineUps: boolean; readOpponentLineUp: boolean }> {
    const none = { readOtherLineUps: false, readOpponentLineUp: false };
    if (!user?.id || !assembly?.encounterId || !assembly.teamId) return none;

    const [encounter, teamId] = await Promise.all([
      EncounterCompetition.findByPk(assembly.encounterId, { attributes: ENCOUNTER_ATTRIBUTES }),
      IsUUID(assembly.teamId)
        ? assembly.teamId
        : Team.findOne({ where: { slug: assembly.teamId }, attributes: ["id"] }).then(
            (team) => team?.id
          ),
    ]);
    if (!encounter || !teamId) return none;

    // Postgres compares uuids without case, a string comparison does not.
    const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
    const side = same(teamId, encounter.homeTeamId)
      ? "home"
      : same(teamId, encounter.awayTeamId)
        ? "away"
        : undefined;
    if (!side) return none;

    if (!(await getOwnSideAccess(user, encounter))[side]) return none;
    const opponent = side === "home" ? "away" : "home";
    return {
      readOtherLineUps: true,
      readOpponentLineUp: (await getLineupAccess(user, encounter))[opponent],
    };
  }

  /**
   * The titulars with the May levels their index was calculated from (C320
   * art. 51§1; Badminton Vlaanderen, BAD-407, A4), with the C700 fallback
   * (BAD-408).
   */
  @Public()
  @ResolveField(() => [PlayerRankingType])
  async titularsPlayers(@Parent() assembly: AssemblyOutput): Promise<PlayerRankingType[]> {
    if (!assembly.titularsPlayerData) return [];

    const system = await this.rankingSystemService.getById(assembly.systemId);
    if (!system) {
      throw new NotFoundException(`${RankingSystem.name}: ${assembly.systemId}`);
    }

    return assembly.titularsPlayerData
      .filter((player): player is Player => player != null)
      .map((player) => {
        const { rankingPlaces, ...rest } = (
          typeof player.toJSON === "function" ? player.toJSON() : player
        ) as Player;
        return {
          ...rest,
          ...competitionLevels(rankingPlaces?.[0] ?? player.rankingPlaces?.[0], system),
        } as PlayerRankingType;
      })
      .sort(sortPlayers);
  }

  /**
   * The base players with the enrollment levels stored on the entry, the ones
   * the base index was calculated from (BAD-401), with the C700 fallback for
   * a discipline an older entry left empty (BAD-408).
   */
  @Public()
  @ResolveField(() => [PlayerRankingType])
  async baseTeamPlayers(@Parent() assembly: AssemblyOutput): Promise<PlayerRankingType[]> {
    if (!assembly.basePlayersData) return [];

    const system = await this.rankingSystemService.getById(assembly.systemId);
    // Keyed in lower case: Postgres compares uuids without case, a Map does not.
    const stored = new Map(
      assembly.basePlayersData
        .filter((player) => !!player.id)
        .map((player) => [`${player.id}`.toLowerCase(), player])
    );
    const basePlayers = await Player.findAll({
      where: { id: [...stored.keys()] },
      paranoid: false,
    });

    return basePlayers
      .map(
        (player) =>
          ({
            ...player.toJSON(),
            ...competitionLevels(stored.get(player.id.toLowerCase()), system ?? undefined),
          }) as PlayerRankingType
      )
      .sort(sortPlayers);
  }

  // Logged in; the team's staff and the timing are checked inside.
  @LoggedIn()
  @Mutation(() => Assembly)
  async createAssembly(@User() user: Player, @Args("assembly") assembly: AssemblyInput) {
    if (!assembly) throw badUserInput("Assembly is required", "assembly");
    if (!assembly.encounterId) throw badUserInput("Encounter is required", "encounterId");
    if (!assembly.teamId) throw badUserInput("Team is required", "teamId");
    if (!user?.id) {
      throw new GraphQLError("You need to log in for this", {
        extensions: { code: ErrorCode.UNAUTHENTICATED },
      });
    }

    const [encounter, team] = await Promise.all([
      EncounterCompetition.findByPk(assembly.encounterId),
      Team.findByPk(assembly.teamId),
    ]);
    if (!encounter) {
      throw new NotFoundException(`${EncounterCompetition.name}: ${assembly.encounterId}`);
    }
    if (!team) {
      throw new NotFoundException(`${Team.name}: ${assembly.teamId}`);
    }
    if (team.id !== encounter.homeTeamId && team.id !== encounter.awayTeamId) {
      throw new BadRequestException(`Team ${team.id} does not play in encounter ${encounter.id}`);
    }

    // One moment decides both who may save and whether the line-up from the start is kept.
    const now = new Date();
    const started = hasEncounterStarted(encounter, now);

    // Checked outside the try below: its catch swallows errors and returns null.
    if (!(await this._canEditAssembly(user, encounter, team, now))) {
      throw new UnauthorizedException(`You do not have permission to edit this team's assembly`);
    }

    // Rules Badminton Vlaanderen made blocking refuse the line-up before the start (BAD-452).
    // From the start the game leader records what was played, so nothing blocks then (S4-V2).
    // Checked outside the try below: its catch swallows errors and returns null.
    if (!started) {
      await this._assertNoBlockingRules(user, assembly, team, encounter);
    }

    this.logger.debug(
      `Saving assembly for encounter ${assembly.encounterId} and team ${assembly.teamId}, by player ${user.fullName}`
    );

    // The ranking date of the line-up from the start (BAD-494), read by the line-up check
    // (BAD-456): saves before the start follow the encounter's date, changes after the start
    // keep the last one checked.
    const rankingDate = encounter.date ? lineUpOrderRankingDate(encounter.date) : null;

    try {
      const [assemblyDb, created] = await Assembly.findOrCreate({
        where: {
          encounterId: assembly.encounterId,
          teamId: assembly.teamId,
        },
        defaults: {
          captainId: assembly?.captainId,
          description: assembly?.description,
          encounterId: assembly.encounterId,
          isComplete: assembly.isComplete,
          teamId: assembly.teamId,
          playerId: user.id,
          rankingDate,
          // Saved for the first time after the start: there is no line-up from the start to keep.
          changedAfterStartAt: started ? now : undefined,
          assembly: mergeLineUp(undefined, assembly),
        } as Assembly,
      });

      if (!created) {
        this.logger.debug(
          `UPDATED: Assembly for encounter with ID ${assembly.encounterId} existed in the database and will be updated`
        );

        // Build update object with only provided fields
        const updateData: Partial<Assembly> = {
          playerId: user.id, // Always update the player who made the change
        };

        // Only update fields that are explicitly provided
        if (assembly.captainId !== undefined) updateData.captainId = assembly.captainId;
        if (assembly.description !== undefined) updateData.description = assembly.description;
        if (assembly.encounterId !== undefined) updateData.encounterId = assembly.encounterId;
        if (assembly.teamId !== undefined) updateData.teamId = assembly.teamId;
        if (assembly.isComplete !== undefined) updateData.isComplete = assembly.isComplete;

        if (!started) {
          updateData.rankingDate = rankingDate;
        } else if (!assemblyDb.changedAfterStartAt) {
          // The first change after the start keeps the line-up as it was at the start
          // (C320 art. 75§3, 76§1). Written in the same update as the change, so two
          // concurrent first changes both keep the same original.
          updateData.startAssembly = assemblyDb.assembly;
          updateData.startCaptainId = assemblyDb.captainId;
          updateData.changedAfterStartAt = now;
          // The date the line-up was last checked against before the start. The encounter's
          // date may have moved since (e.g. finished on a later date), so only a line-up never
          // saved since this field was added falls back to the current date.
          updateData.rankingDate = assemblyDb.rankingDate ?? rankingDate;
        }

        const storedLineUp = assemblyDb.assembly;
        const updatedAssembly = mergeLineUp(storedLineUp, assembly);

        updateData.assembly = updatedAssembly;

        const updated = await assemblyDb.update(updateData);
        await this._syncTeamPlayers(
          user.id,
          team.id,
          encounter.id,
          storedLineUp,
          updatedAssembly,
          started
        );
        await this._refreshEncounterGames(assembly.encounterId);
        return updated;
      }

      this.logger.debug(
        `CREATED: A new assembly for encounter with ID ${assembly.encounterId} was created.`
      );
      await this._syncTeamPlayers(
        user.id,
        team.id,
        encounter.id,
        undefined,
        assemblyDb.assembly,
        started
      );
      await this._refreshEncounterGames(assembly.encounterId);
      return assemblyDb;
    } catch (error) {
      this.logger.error(error);
      return null;
    }
  }

  /**
   * Puts the line-up's players on the team's player list and takes off those who left it
   * (BAD-497). The line-up is already saved: a failure here is logged and reported, and does
   * not undo the save.
   */
  private async _syncTeamPlayers(
    actorId: string,
    teamId: string,
    encounterId: string,
    before: AssemblyData | null | undefined,
    after: AssemblyData | null | undefined,
    started: boolean
  ) {
    try {
      await syncTeamPlayersFromLineUp(this._sequelize, {
        teamId,
        encounterId,
        before,
        after,
        started,
        actorId,
      });
    } catch (error) {
      this.logger.error(`Could not update the player list of team ${teamId}`, error);
      Sentry.captureException(error);
    }
  }

  /**
   * Refuses the line-up with `VALIDATION_FAILED` (issue `line-up-rules`) when a rule Badminton
   * Vlaanderen set to blocking fails for it, before anything is written (BAD-452, S4-V1). Checks
   * the line-up as it will be saved: the stored one with the input's changes. Skips the check
   * when no rule blocks for this club, which is the default.
   */
  private async _assertNoBlockingRules(
    user: Player,
    input: AssemblyInput,
    team: Team,
    encounter: EncounterCompetition
  ) {
    const runFor = { playerId: user.id, teamId: team.id, clubId: team.clubId };
    if (!(await this.assemblyService.anyRuleBlocks(runFor))) return;

    // The refusal lists the findings, so the checks that read other saved line-ups follow the
    // line-up visibility rule here too (BAD-454).
    const access = await getOwnSideAccess(user, encounter);
    const readOtherLineUps = team.id === encounter.homeTeamId ? access.home : access.away;

    const stored = await Assembly.findOne({
      where: { encounterId: input.encounterId, teamId: input.teamId },
      attributes: ["assembly"],
    });
    const lineUp = mergeLineUp(stored?.assembly, input);

    let result: AssemblyOutput;
    try {
      result = await this.assemblyService.validate(
        {
          encounterId: input.encounterId,
          teamId: input.teamId,
          systemId: input.systemId,
          ...lineUp,
        },
        runFor,
        { readOtherLineUps }
      );
    } catch (error) {
      // A data problem (for example a missing season or sub-event) must not block a club that
      // may well be in order: save, and let us know (BAD-452).
      this.logger.error(
        `Could not check the blocking line-up rules for team ${team.id} in encounter ${input.encounterId}; saving anyway`,
        error
      );
      Sentry.captureException(error);
      return;
    }

    // Decided from the errors themselves, not from a summary flag.
    const errors = (result.errors ?? [])
      .filter((error) => error.blocking === true)
      .map(({ message, params }) => ({ message, params }));
    if (errors.length === 0) return;

    this.logger.warn(
      `User ${user.id} refused to save the assembly of team ${team.id} in encounter ${input.encounterId}: ${ErrorCode.VALIDATION_FAILED} (${errors.map((e) => e.message).join(", ")})`
    );
    throw new GraphQLError("The line-up breaks a blocking rule", {
      extensions: { code: ErrorCode.VALIDATION_FAILED, issue: "line-up-rules", errors },
    });
  }

  /**
   * Badminton Vlaanderen staff (`change-any:encounter`, `edit-any:club`) may always save an
   * assembly. The team's captain, its temporary captain for this encounter and the club's team
   * or result admins only before the planned start (C320 art. 75§3, BAD-494). The encounter's
   * game leader from the planned start until the end of the result edit window. Expects `team`
   * to play in `encounter`.
   */
  private async _canEditAssembly(
    user: Player,
    encounter: EncounterCompetition,
    team: Team,
    now: Date
  ): Promise<boolean> {
    const started = hasEncounterStarted(encounter, now);
    const tempCaptainId =
      encounter.homeTeamId === team.id ? encounter.tempHomeCaptainId : encounter.tempAwayCaptainId;
    const isCaptain = user.id === team.captainId || user.id === tempCaptainId;
    if (isCaptain && !started) {
      return true;
    }

    const staffClaims = [Permission.ChangeAnyEncounter, Permission.EditAnyClub];
    const clubClaims = [
      forClub(team.clubId, Permission.EditTeam),
      forClub(team.clubId, Permission.EnterResults),
    ];
    const hasClaim = await holds(
      user,
      ...(started ? staffClaims : [...staffClaims, ...clubClaims])
    );
    if (hasClaim) return true;

    if (user.id === encounter.gameLeaderId) {
      this._refuseLogged(user, encounter, team, () => assertGameLeaderWindowOpen(encounter, now));
      return true;
    }

    if (started && (isCaptain || (await holds(user, ...clubClaims)))) {
      this._refuseLogged(user, encounter, team, () => assertEncounterNotStarted(encounter, now));
    }
    return false;
  }

  /** Runs a period check and logs the refusal before rethrowing it. */
  private _refuseLogged(
    user: Player,
    encounter: EncounterCompetition,
    team: Team,
    check: () => void
  ): void {
    try {
      check();
    } catch (error) {
      this.logger.warn(
        `User ${user.id} refused to save the assembly of team ${team.id} in encounter ${encounter.id}: ${(error as GraphQLError).extensions?.["code"] ?? (error as Error).message}`
      );
      throw error;
    }
  }

  private async _refreshEncounterGames(encounterId: string): Promise<void> {
    try {
      await this.encounterGamesService.generateGames(encounterId);
    } catch (err) {
      // Non-fatal: log and continue — the assembly itself was saved successfully
      this.logger.warn(
        `generateGames after assembly save failed for encounter ${encounterId}: ${(err as Error)?.message}`
      );
    }
  }
}

type LineUp = NonNullable<Assembly["assembly"]>;

/**
 * The line-up after a save: the stored one, with every field the input gives replaced. Empty
 * entries in the doubles are dropped. Every key is present, so the stored JSON keeps its shape.
 */
export function mergeLineUp(current: Assembly["assembly"] | undefined, input: AssemblyInput) {
  const stored: Partial<LineUp> = current ?? {};
  const doubles = (players: string[] | undefined) => (players || []).filter((id) => id != null);

  return {
    single1: input.single1 !== undefined ? input.single1 : stored.single1 || undefined,
    single2: input.single2 !== undefined ? input.single2 : stored.single2 || undefined,
    single3: input.single3 !== undefined ? input.single3 : stored.single3 || undefined,
    single4: input.single4 !== undefined ? input.single4 : stored.single4 || undefined,
    double1: input.double1 !== undefined ? doubles(input.double1) : stored.double1 || [],
    double2: input.double2 !== undefined ? doubles(input.double2) : stored.double2 || [],
    double3: input.double3 !== undefined ? doubles(input.double3) : stored.double3 || [],
    double4: input.double4 !== undefined ? doubles(input.double4) : stored.double4 || [],
    subtitudes: input.subtitudes !== undefined ? input.subtitudes || [] : stored.subtitudes || [],
  };
}
