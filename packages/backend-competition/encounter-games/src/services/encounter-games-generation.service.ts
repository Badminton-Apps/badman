import {
  AssemblyData,
  EncounterCompetition,
  Game,
  findLatestRankingPlaces,
  GamePlayerMembership,
  LatestRankingPlace,
  RankingSystem,
  Team,
} from "@badman/backend-database";
import {
  competitionLevels,
  GameLinkType,
  GameStatus,
  GameType,
  getAssemblyPositionsInOrder,
  lineUpOrderRankingDate,
  SubEventTypeEnum,
} from "@badman/utils";
import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { Transaction } from "sequelize";
import { Sequelize } from "sequelize-typescript";

export interface GameSlot {
  order: number;
  assemblyPosition: string;
  gameType: GameType;
  homePlayerIds: string[];
  awayPlayerIds: string[];
}

@Injectable()
export class EncounterGamesGenerationService {
  private readonly logger = new Logger(EncounterGamesGenerationService.name);

  constructor(private _sequelize: Sequelize) {}

  async generateGames(encounterId: string, transaction?: Transaction): Promise<Game[]> {
    if (transaction) {
      return this._generate(encounterId, transaction);
    }
    return this._sequelize.transaction((t) => this._generate(encounterId, t));
  }

  private async _generate(encounterId: string, transaction: Transaction): Promise<Game[]> {
    // 1. Load encounter with required associations
    const encounter = await EncounterCompetition.findByPk(encounterId, {
      include: [{ model: Team, as: "home", paranoid: false }],
      transaction,
    });

    if (!encounter) {
      throw new NotFoundException(`EncounterCompetition not found: ${encounterId}`);
    }

    // 2. Determine team type from home team
    const home = encounter.home;
    if (!home) {
      throw new NotFoundException(`Home team not found for encounter: ${encounterId}`);
    }

    const teamType = home.type as SubEventTypeEnum;

    if (!teamType || !Object.values(SubEventTypeEnum).includes(teamType)) {
      throw new Error(`Unknown team type "${teamType}" for encounter: ${encounterId}`);
    }

    // 3. Get ordered assembly positions
    const positions = getAssemblyPositionsInOrder(teamType);
    if (positions.length === 0) {
      throw new Error(`No assembly positions found for team type: ${teamType}`);
    }

    // 4. Get home and away assemblies
    const assemblies = await encounter.getAssemblies({ transaction });
    const homeAssembly = assemblies.find((a) => a.teamId === encounter.homeTeamId);
    const awayAssembly = assemblies.find((a) => a.teamId === encounter.awayTeamId);

    const homeData: AssemblyData = homeAssembly?.assembly ?? {};
    const awayData: AssemblyData = awayAssembly?.assembly ?? {};

    // 5. Load existing games for idempotency check
    const existingGames = await Game.findAll({
      where: { linkId: encounterId, linkType: GameLinkType.COMPETITION },
      transaction,
    });

    const existingOrders = new Set(existingGames.map((g) => g.order));

    // 6. Build slots and create missing games; collect the memberships the
    //    assembly asks for, for new games and for existing unplayed ones
    const newGames: Game[] = [];
    const wanted: WantedMemberships[] = [];

    for (let i = 0; i < positions.length; i++) {
      const order = i + 1;
      const assemblyPosition = positions[i];
      const homePlayerIds = this.extractPlayerIds(homeData, assemblyPosition);
      const awayPlayerIds = this.extractPlayerIds(awayData, assemblyPosition);
      const gameType = this.resolveGameType(teamType, assemblyPosition);

      if (existingOrders.has(order)) {
        // Slot already exists — for unplayed games, refresh the game type and player
        // memberships whenever assembly data is available. This handles the case where
        // the slot was created before the assembly was submitted (game type was
        // incorrectly defaulted, player memberships were empty).
        const existingGame = existingGames.find((g) => g.order === order);
        const isUnplayed =
          existingGame && (existingGame.winner == null || existingGame.winner === 0);
        const hasAssemblyData = homePlayerIds.length > 0 || awayPlayerIds.length > 0;

        // A finished encounter holds a result confirmed in Badman: refreshing it from the
        // assembly would replace the players the game leader entered. Missing slots are still
        // created so a damaged result can be restored through the form.
        if (existingGame && isUnplayed && !encounter.finished) {
          // Fix the game type if it was set incorrectly (e.g. all-MX bug for mixed teams)
          if (existingGame.gameType !== gameType) {
            await existingGame.update({ gameType }, { transaction });
            this.logger.debug(
              `Fixed gameType for slot ${order} (${assemblyPosition}): ${existingGame.gameType} → ${gameType}`
            );
          }
          if (hasAssemblyData) {
            wanted.push({
              gameId: existingGame.id,
              existing: true,
              players: this.slotPlayers(homePlayerIds, awayPlayerIds),
            });
          }
        } else {
          this.logger.debug(`Slot ${order} already exists for encounter ${encounterId}, skipping`);
        }
        continue;
      }

      const game = await Game.create(
        {
          linkId: encounterId,
          linkType: GameLinkType.COMPETITION,
          order,
          gameType,
          status: GameStatus.NORMAL,
          visualCode: undefined,
        },
        { transaction }
      );

      wanted.push({
        gameId: game.id,
        existing: false,
        players: this.slotPlayers(homePlayerIds, awayPlayerIds),
      });

      newGames.push(game);
      this.logger.debug(
        `Created game slot ${order} (${assemblyPosition}, ${gameType}) for encounter ${encounterId}`
      );
    }

    // 7. Write only the memberships that differ from what is stored
    await this.writePlayerMemberships(wanted, encounter, transaction);

    this.logger.log(
      `generateGames: created ${newGames.length} new game(s) for encounter ${encounterId} (${existingOrders.size} already existed)`
    );

    // Return all games, ordered like the database would (nulls last), without
    // reading them again: the instances above are up to date.
    return [...existingGames, ...newGames].sort(
      (a, b) => (a.order ?? Number.POSITIVE_INFINITY) - (b.order ?? Number.POSITIVE_INFINITY)
    );
  }

  private extractPlayerIds(data: AssemblyData, position: string): string[] {
    const value = (data as Record<string, string | string[] | undefined>)[position];
    if (!value) return [];
    if (Array.isArray(value)) return value.filter(Boolean);
    return [value];
  }

  private resolveGameType(teamType: SubEventTypeEnum, position: string): GameType {
    if (teamType === SubEventTypeEnum.MX) {
      // For mixed teams: single* = singles, double1/double2 = men's/women's doubles,
      // double3/double4 = mixed doubles (Gemengd Dubbel)
      if (position.startsWith("single")) return GameType.S;
      if (position === "double1" || position === "double2") return GameType.D;
      return GameType.MX; // double3, double4
    }
    return position.startsWith("single") ? GameType.S : GameType.D;
  }

  private slotPlayers(homePlayerIds: string[], awayPlayerIds: string[]): SlotPlayer[] {
    return [
      ...homePlayerIds.map((playerId, idx) => ({ playerId, team: 1, player: idx + 1 })),
      ...awayPlayerIds.map((playerId, idx) => ({ playerId, team: 2, player: idx + 1 })),
    ];
  }

  /**
   * Writes the memberships the assembly asks for. An existing game whose stored
   * memberships already match (same players, positions and levels) is left
   * alone; the others are replaced. The players' places, the stored
   * memberships and the ranking system are read once for the encounter, and
   * the writes are one delete and one bulk insert (BAD-416, D2).
   *
   * The levels are the ones on the playing date of the encounter, with the
   * C700 fallback, as the sync of games stores them (BAD-407, A4; BAD-408).
   */
  private async writePlayerMemberships(
    wanted: WantedMemberships[],
    encounter: EncounterCompetition,
    transaction: Transaction
  ): Promise<void> {
    const encounterId = encounter.id;
    if (wanted.length === 0) {
      return;
    }

    const system = await RankingSystem.findOne({ where: { primary: true }, transaction });
    const systemId = system?.id;

    const playerIds = [...new Set(wanted.flatMap((w) => w.players.map((p) => p.playerId)))];
    const places =
      systemId && playerIds.length > 0
        ? await findLatestRankingPlaces({
            playerIds,
            systemId,
            onOrBefore: lineUpOrderRankingDate(encounter.date),
            transaction,
          })
        : new Map<string, LatestRankingPlace>();
    // Keyed in lower case: Postgres compares uuids without case, a Map does not.
    const placeByPlayer = new Map(
      [...places.values()].map((p) => [`${p.playerId}`.toLowerCase(), p])
    );

    const existingGameIds = wanted.filter((w) => w.existing).map((w) => w.gameId);
    const stored =
      existingGameIds.length > 0
        ? await GamePlayerMembership.findAll({ where: { gameId: existingGameIds }, transaction })
        : [];
    const storedByGame = new Map<string, MembershipRow[]>();
    for (const row of stored) {
      const gameId = row.gameId as string;
      storedByGame.set(gameId, [...(storedByGame.get(gameId) ?? []), row]);
    }

    const toReplace: string[] = [];
    const rows: MembershipRow[] = [];
    for (const { gameId, existing, players } of wanted) {
      const gameRows = players.map(({ playerId, team, player }) => {
        const found = placeByPlayer.get(playerId.toLowerCase());
        const place = system
          ? competitionLevels(found, system)
          : { single: null, double: null, mix: null };
        return {
          playerId,
          gameId,
          team,
          player,
          systemId: systemId ?? null,
          single: place.single,
          double: place.double,
          mix: place.mix,
        };
      });
      if (existing) {
        if (sameMemberships(storedByGame.get(gameId) ?? [], gameRows)) {
          continue;
        }
        toReplace.push(gameId);
        this.logger.debug(
          `Refreshed player memberships for game ${gameId} in encounter ${encounterId}`
        );
      }
      rows.push(...gameRows);
    }

    if (toReplace.length > 0) {
      await GamePlayerMembership.destroy({ where: { gameId: toReplace }, transaction });
    }
    if (rows.length > 0) {
      await GamePlayerMembership.bulkCreate(rows, { transaction });
    }
  }
}

interface SlotPlayer {
  playerId: string;
  team: number;
  player: number;
}

interface WantedMemberships {
  gameId: string;
  /** false for a game created in this run: it has no memberships yet. */
  existing: boolean;
  players: SlotPlayer[];
}

// A type alias, not an interface: bulkCreate needs an implicit index signature.
type MembershipRow = {
  playerId?: string | null;
  gameId?: string | null;
  team?: number | null;
  player?: number | null;
  systemId?: string | null;
  single?: number | null;
  double?: number | null;
  mix?: number | null;
};

const MEMBERSHIP_FIELDS = [
  "playerId",
  "team",
  "player",
  "systemId",
  "single",
  "double",
  "mix",
] as const;

/** Whether the stored memberships of a game hold exactly the wanted rows. */
function sameMemberships(stored: MembershipRow[], wanted: MembershipRow[]): boolean {
  if (stored.length !== wanted.length) {
    return false;
  }
  // Postgres returns the stored player id in lower case; the assembly may not.
  const key = (row: MembershipRow) =>
    MEMBERSHIP_FIELDS.map((field) => {
      const value = row[field];
      if (value == null) {
        return "";
      }
      return field === "playerId" ? `${value}`.toLowerCase() : `${value}`;
    }).join("|");
  const storedKeys = stored.map(key).sort();
  const wantedKeys = wanted.map(key).sort();
  return storedKeys.every((k, i) => k === wantedKeys[i]);
}
