import { AssemblyInput, AssemblyOutput, AssemblyValidationService } from "@badman/backend-assembly";
import { User } from "@badman/backend-authorization";
import {
  Assembly,
  EncounterCompetition,
  Player,
  PlayerRankingType,
  RankingLastPlace,
  RankingPlace,
  RankingSystem,
  Team,
} from "@badman/backend-database";
import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import { RankingSystemService } from "@badman/backend-ranking";
import { getRankingProtected, sortPlayers } from "@badman/utils";
import {
  BadRequestException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { GraphQLError } from "graphql";
import { assertGameLeaderWindowOpen } from "./result-edit-window";
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";

@Resolver(() => AssemblyOutput)
export class AssemblyResolver {
  private readonly logger = new Logger(AssemblyResolver.name);
  constructor(
    private assemblyService: AssemblyValidationService,
    private readonly rankingSystemService: RankingSystemService,
    private readonly encounterGamesService: EncounterGamesGenerationService
  ) {}

  @Query(() => AssemblyOutput, {
    description: `Validate the assembly\n\r**note**: the levels are the ones from may!`,
  })
  async validateAssembly(
    @User() user: Player,
    @Args("assembly") assembly: AssemblyInput
  ): Promise<AssemblyOutput> {
    return this.assemblyService.validate(assembly, { playerId: user.id, teamId: assembly.teamId });
  }

  @ResolveField(() => [PlayerRankingType])
  async titularsPlayers(@Parent() assembly: AssemblyOutput): Promise<PlayerRankingType[]> {
    if (!assembly.titularsPlayerData) return [];

    const p = await Player.findAll({
      where: {
        id: assembly?.titularsPlayerData
          ?.filter((player) => player != null || player != undefined)
          ?.map((player) => player.id),
      },
      include: [RankingLastPlace],
    });

    const system = await this.rankingSystemService.getById(assembly.systemId);

    if (!system) {
      throw new NotFoundException(`${RankingSystem.name}: ${assembly.systemId}`);
    }

    const results = await Promise.all(
      p.map(async (player) => {
        const ranking = await player.getCurrentRanking(assembly.systemId ?? "");
        const place = getRankingProtected(ranking as RankingPlace, system);

        return {
          ...player.toJSON(),
          single: place?.single,
          double: place?.double,
          mix: place?.mix,
        };
      })
    );

    return results.sort(sortPlayers);
  }

  @ResolveField(() => [PlayerRankingType])
  async baseTeamPlayers(@Parent() assembly: AssemblyOutput): Promise<PlayerRankingType[]> {
    if (!assembly.basePlayersData) return [];

    const basePlayers = await Player.findAll({
      where: {
        id: (assembly.basePlayersData?.map((player) => player.id) ?? []) as string[],
      },
      include: [RankingLastPlace],
    });

    const playersWithRankings = await Promise.all(
      basePlayers.map(async (player) => {
        const ranking = await player.getCurrentRanking(assembly.systemId ?? "");
        return {
          ...player.toJSON(),
          single: ranking?.single,
          double: ranking?.double,
          mix: ranking?.mix,
        };
      })
    );
    return (playersWithRankings || []).sort(sortPlayers);
  }

  @Mutation(() => Assembly)
  async createAssembly(@User() user: Player, @Args("assembly") assembly: AssemblyInput) {
    if (!assembly) throw new Error("Assembly is required");
    if (!assembly.encounterId) throw new Error("Encounter is required");
    if (!assembly.teamId) throw new Error("Team is required");
    if (!user?.id) throw new Error("User is required");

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

    // Checked outside the try below: its catch swallows errors and returns null.
    if (!(await this._canEditAssembly(user, encounter, team))) {
      throw new UnauthorizedException(`You do not have permission to edit this team's assembly`);
    }

    this.logger.debug(
      `Saving assembly for encounter ${assembly.encounterId} and team ${assembly.teamId}, by player ${user.fullName}`
    );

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
          assembly: {
            single1: assembly?.single1 || undefined,
            single2: assembly?.single2 || undefined,
            single3: assembly?.single3 || undefined,
            single4: assembly?.single4 || undefined,
            double1: (assembly?.double1 || []).filter((id) => id != null),
            double2: (assembly?.double2 || []).filter((id) => id != null),
            double3: (assembly?.double3 || []).filter((id) => id != null),
            double4: (assembly?.double4 || []).filter((id) => id != null),
            subtitudes: assembly?.subtitudes || [],
          },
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

        // Handle assembly data - ensure all keys are always present
        const currentAssembly = assemblyDb.assembly || {};

        // Start with a complete structure with all required keys
        const updatedAssembly = {
          single1: currentAssembly.single1 || undefined,
          single2: currentAssembly.single2 || undefined,
          single3: currentAssembly.single3 || undefined,
          single4: currentAssembly.single4 || undefined,
          double1: currentAssembly.double1 || [],
          double2: currentAssembly.double2 || [],
          double3: currentAssembly.double3 || [],
          double4: currentAssembly.double4 || [],
          subtitudes: currentAssembly.subtitudes || [],
        };

        // Only update fields that are explicitly provided
        if (assembly.single1 !== undefined) updatedAssembly.single1 = assembly.single1;
        if (assembly.single2 !== undefined) updatedAssembly.single2 = assembly.single2;
        if (assembly.single3 !== undefined) updatedAssembly.single3 = assembly.single3;
        if (assembly.single4 !== undefined) updatedAssembly.single4 = assembly.single4;
        if (assembly.double1 !== undefined)
          updatedAssembly.double1 = (assembly.double1 || []).filter((id) => id != null);
        if (assembly.double2 !== undefined)
          updatedAssembly.double2 = (assembly.double2 || []).filter((id) => id != null);
        if (assembly.double3 !== undefined)
          updatedAssembly.double3 = (assembly.double3 || []).filter((id) => id != null);
        if (assembly.double4 !== undefined)
          updatedAssembly.double4 = (assembly.double4 || []).filter((id) => id != null);
        if (assembly.subtitudes !== undefined)
          updatedAssembly.subtitudes = assembly.subtitudes || [];

        updateData.assembly = updatedAssembly;

        const updated = await assemblyDb.update(updateData);
        await this._refreshEncounterGames(assembly.encounterId);
        return updated;
      }

      this.logger.debug(
        `CREATED: A new assembly for encounter with ID ${assembly.encounterId} was created.`
      );
      await this._refreshEncounterGames(assembly.encounterId);
      return assemblyDb;
    } catch (error) {
      this.logger.error(error);
      return null;
    }
  }

  /**
   * The team's captain, its temporary captain for this encounter, and club or encounter
   * admins may save an assembly, and the encounter's game leader from the planned start until
   * the end of the result edit window. Expects `team` to play in `encounter`.
   */
  private async _canEditAssembly(
    user: Player,
    encounter: EncounterCompetition,
    team: Team
  ): Promise<boolean> {
    const tempCaptainId =
      encounter.homeTeamId === team.id ? encounter.tempHomeCaptainId : encounter.tempAwayCaptainId;
    if (user.id === team.captainId || user.id === tempCaptainId) {
      return true;
    }

    const hasClaim = await user.hasAnyPermission([
      "change-any:encounter",
      "edit-any:club",
      `${team.clubId}_edit:team`,
      `${team.clubId}_enter:results`,
    ]);
    if (hasClaim) return true;

    if (user.id !== encounter.gameLeaderId) return false;

    try {
      assertGameLeaderWindowOpen(encounter);
    } catch (error) {
      this.logger.warn(
        `Game leader ${user.id} refused to save the assembly of team ${team.id} in encounter ${encounter.id}: ${(error as GraphQLError).extensions?.["code"] ?? (error as Error).message}`
      );
      throw error;
    }
    return true;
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
