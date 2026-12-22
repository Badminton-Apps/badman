import {
  Assembly,
  Club,
  ClubPlayerMembership,
  DrawCompetition,
  EncounterCompetition,
  EntryCompetitionPlayer,
  EventCompetition,
  EventEntry,
  findEnrollmentRankingPlaces,
  findLatestRankingPlaces,
  MetaEntry,
  Player,
  RankingSystem,
  SubEventCompetition,
  Team,
} from "@badman/backend-database";
import { ValidationService } from "@badman/backend-validation";
import {
  BRUSSELS_TIME_ZONE,
  brusselsDayRange,
  competitionLevels,
  DisciplineLevels,
  getBestPlayers,
  getBestPlayersFromTeam,
  hasEncounterStarted,
  IsUUID,
  LevelType,
  savedLineUpOrderRankingDate,
  SubEventTypeEnum,
  toCalendarDate,
} from "@badman/utils";
import { Logger, NotFoundException, OnModuleDestroy } from "@nestjs/common";
import moment from "moment-timezone";
import { Op } from "sequelize";
import { attachRankingPlaces } from "../ranking-places";
import {
  AssemblyOutput,
  AssemblyValidationData,
  AssemblyValidationError,
  OtherLineUp,
} from "../../models";
import {
  bindsBasePlayers,
  lineUpPlayers,
  PlayerClubRule,
  PlayerCompStatusRule,
  PlayerGenderRule,
  PlayerMaxGamesRule,
  PlayerMinLevelRule,
  PlayerOrderRule,
  PlayerOtherLineUpRule,
  PlayerSubstituteLevelRule,
  SamePairsRule,
  TeamBaseIndexRule,
  TeamClubBaseRule,
  TeamCompleteRule,
  TeamSubeventIndexRule,
  TeamSubstitutesRule,
} from "./rules";

export interface ValidateOptions {
  /**
   * Whether the checks may read other saved line-ups: the opponent's for pairs that would meet
   * twice (BAD-461) and the club's other line-ups that day (BAD-454). Their messages name players
   * on those line-ups, so only set it for a caller who may see the team's own line-up under the
   * line-up visibility rule (docs/lineup-visibility-rules.md). Off by default: the two checks then
   * find nothing.
   */
  readOtherLineUps?: boolean;
  /**
   * Whether the check for pairs that would meet twice (BAD-461) may read the opponent's saved
   * line-up. Its warning tells which pairs that line-up holds, so only set it for a caller who
   * may see the opponent's line-up under the visibility rule (BAD-485, BAD-470). Needs
   * `readOtherLineUps` too.
   */
  readOpponentLineUp?: boolean;
}

export class AssemblyValidationService
  extends ValidationService<AssemblyValidationData, AssemblyValidationError<unknown>>
  implements OnModuleDestroy
{
  override group = "team-assembly";

  private readonly _logger = new Logger(AssemblyValidationService.name);

  // OPTIMIZATION: Simple player cache to avoid refetching same players.
  // Keyed on player, ranking system and season: the cached player carries the
  // May ranking of that system and season (BAD-392, BAD-407).
  private playerCache = new Map<string, Player>();

  // OPTIMIZATION: Cache for heavy database queries
  private clubTeamsCache = new Map<string, { teams: Team[]; timestamp: number }>();
  private seasonSubEventsCache = new Map<
    string,
    { subEvents: EventCompetition[]; timestamp: number }
  >();
  private membershipCache = new Map<string, { memberships: EventEntry[]; timestamp: number }>();

  private readonly DATA_CACHE_TTL = 30 * 60 * 1000; // 30 minutes for more stable data

  // Rate limiting for cache memory logging (log at most once per 60 seconds)
  private lastCacheLogTime = 0;
  private readonly CACHE_LOG_INTERVAL = 60 * 1000; // 60 seconds

  // Interval ID for cache cleanup
  private cacheCleanupInterval?: NodeJS.Timeout;
  override async onApplicationBootstrap() {
    this._logger.log("Initializing rules");

    await this.clearRules();

    // Set up simple cache cleanup every 5 minutes
    this.cacheCleanupInterval = setInterval(
      () => {
        this.cleanupPlayerCaches();
      },
      5 * 60 * 1000
    );

    await this.registerRule(PlayerCompStatusRule);
    await this.registerRule(TeamBaseIndexRule);
    await this.registerRule(TeamSubeventIndexRule);
    await this.registerRule(TeamClubBaseRule);
    await this.registerRule(PlayerOrderRule);
    await this.registerRule(PlayerMinLevelRule);
    await this.registerRule(PlayerMaxGamesRule);
    await this.registerRule(PlayerGenderRule);
    await this.registerRule(PlayerClubRule);
    await this.registerRule(SamePairsRule);
    await this.registerRule(TeamCompleteRule);
    await this.registerRule(TeamSubstitutesRule);
    await this.registerRule(PlayerSubstituteLevelRule);
    await this.registerRule(PlayerOtherLineUpRule);

    this._logger.log("Rules initialized");
  }

  onModuleDestroy() {
    // Clean up cache cleanup interval when service is destroyed
    if (this.cacheCleanupInterval) {
      clearInterval(this.cacheCleanupInterval);
      this._logger.debug("Cache cleanup interval cleared");
    }
  }

  /**
   * OPTIMIZATION: Simple cache cleanup
   */
  private cleanupPlayerCaches(): void {
    const now = Date.now();

    // Clean up expired data caches
    for (const [key, entry] of this.clubTeamsCache.entries()) {
      if (now - entry.timestamp > this.DATA_CACHE_TTL) {
        this.clubTeamsCache.delete(key);
      }
    }
    for (const [key, entry] of this.seasonSubEventsCache.entries()) {
      if (now - entry.timestamp > this.DATA_CACHE_TTL) {
        this.seasonSubEventsCache.delete(key);
      }
    }
    for (const [key, entry] of this.membershipCache.entries()) {
      if (now - entry.timestamp > this.DATA_CACHE_TTL) {
        this.membershipCache.delete(key);
      }
    }

    // Keep player cache size reasonable (max 200 players)
    if (this.playerCache.size > 200) {
      const entries = Array.from(this.playerCache.entries());
      this.playerCache.clear();
      // Keep last 100 entries
      entries.slice(-100).forEach(([key, player]) => {
        this.playerCache.set(key, player);
      });
      this._logger.debug(`🧹 [CACHE] Cleaned up player cache, kept 100 most recent players`);
    }

    // Keep data caches reasonable size
    if (this.clubTeamsCache.size > 20) {
      const entries = Array.from(this.clubTeamsCache.entries());
      entries.sort((a, b) => b[1].timestamp - a[1].timestamp);
      this.clubTeamsCache.clear();
      entries.slice(0, 10).forEach(([key, entry]) => {
        this.clubTeamsCache.set(key, entry);
      });
      this._logger.debug(`🧹 [CACHE] Cleaned up club teams cache, kept 10 most recent entries`);
    }

    if (this.seasonSubEventsCache.size > 20) {
      const entries = Array.from(this.seasonSubEventsCache.entries());
      entries.sort((a, b) => b[1].timestamp - a[1].timestamp);
      this.seasonSubEventsCache.clear();
      entries.slice(0, 10).forEach(([key, entry]) => {
        this.seasonSubEventsCache.set(key, entry);
      });
      this._logger.debug(
        `🧹 [CACHE] Cleaned up season subevents cache, kept 10 most recent entries`
      );
    }

    if (this.membershipCache.size > 20) {
      const entries = Array.from(this.membershipCache.entries());
      entries.sort((a, b) => b[1].timestamp - a[1].timestamp);
      this.membershipCache.clear();
      entries.slice(0, 10).forEach(([key, entry]) => {
        this.membershipCache.set(key, entry);
      });
      this._logger.debug(`🧹 [CACHE] Cleaned up memberships cache, kept 10 most recent entries`);
    }
  }

  /**
   * A player's May levels, the ones that decide who may play in the team and
   * the titular index (C320 art. 51§1; Badminton Vlaanderen, BAD-407, A4).
   * rankingPlaces[0] is the enrollment ranking place (newest evaluation up to
   * and including 7 May); a missing discipline or player gets the C700
   * fallback (`competitionLevels`, BAD-408).
   */
  private getSnapshotRanking(player: Player, system: RankingSystem): DisciplineLevels {
    return competitionLevels(player.rankingPlaces?.[0], system);
  }

  /**
   * OPTIMIZATION: Batch fetch players with rankings
   *
   * Fetches multiple players in a single query with their ranking data.
   * Checks cache first and only fetches missing players from database.
   *
   * @param playerIds Array of player IDs to fetch
   * @param system Ranking system for filtering rankings
   * @param season Season whose May ranking the players get as rankingPlaces[0]
   * @returns Array of players with rankings loaded
   */
  private async batchFetchPlayersWithCache(
    playerIds: string[],
    system: RankingSystem,
    season: number
  ): Promise<Player[]> {
    const normalizedPlayerIds = (playerIds ?? [])
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      .map((p) => p.trim())
      .filter((p) => IsUUID(p));

    if (normalizedPlayerIds.length === 0) {
      return [];
    }

    const uniquePlayerIds = [...new Set(normalizedPlayerIds)];
    const results: Player[] = [];
    const missingIds: string[] = [];

    const cacheKey = (playerId: string) => `${playerId}|${system.id}|${season}`;

    // Check cache first
    for (const playerId of uniquePlayerIds) {
      const cached = this.playerCache.get(cacheKey(playerId));
      if (cached) {
        results.push(cached);
      } else {
        missingIds.push(playerId);
      }
    }

    // Batch fetch missing players
    if (missingIds.length > 0) {
      const fetchedPlayers = await Player.findAll({
        where: {
          id: missingIds,
        },
        attributes: [
          "id",
          "gender",
          "competitionPlayer",
          "memberId",
          "fullName",
          "firstName",
          "lastName",
        ],
      });

      // The May ranking: the enrollment ranking of the season (BAD-407, A4)
      const places = await findEnrollmentRankingPlaces({
        playerIds: missingIds,
        systemId: system.id,
        season,
      });
      attachRankingPlaces(fetchedPlayers, places);

      // Cache fetched players
      for (const player of fetchedPlayers) {
        this.playerCache.set(cacheKey(player.id), player);
        results.push(player);
      }
    }

    return results;
  }

  /**
   * OPTIMIZATION: Get club teams with caching
   */
  private async getClubTeamsWithCache(
    clubId: string,
    type: string,
    season: number
  ): Promise<Team[]> {
    const cacheKey = `${clubId}-${type}-${season}`;
    const cached = this.clubTeamsCache.get(cacheKey);

    if (cached && Date.now() - cached.timestamp < this.DATA_CACHE_TTL) {
      return cached.teams;
    }

    const teams = await Team.findAll({
      attributes: ["id", "name", "teamNumber"],
      where: { clubId, type, season },
    });

    this.clubTeamsCache.set(cacheKey, {
      teams,
      timestamp: Date.now(),
    });

    return teams;
  }

  /**
   * OPTIMIZATION: Get season subevents with caching
   */
  private async getSeasonSubEventsWithCache(season: number): Promise<EventCompetition[]> {
    const cacheKey = `season-${season}`;
    const cached = this.seasonSubEventsCache.get(cacheKey);

    if (cached && Date.now() - cached.timestamp < this.DATA_CACHE_TTL) {
      return cached.subEvents;
    }

    const subEvents = await EventCompetition.findAll({
      attributes: ["id"],
      where: { season },
      include: [
        {
          model: SubEventCompetition,
          attributes: ["id"],
          required: true,
        },
      ],
    });

    this.seasonSubEventsCache.set(cacheKey, {
      subEvents,
      timestamp: Date.now(),
    });

    return subEvents;
  }

  /**
   * OPTIMIZATION: Get memberships with caching
   */
  private async getMembershipsWithCache(
    clubId: string,
    season: number,
    type: string,
    subEventIds: string[]
  ): Promise<EventEntry[]> {
    const cacheKey = `${clubId}-${season}-${type}`;
    const cached = this.membershipCache.get(cacheKey);

    if (cached && Date.now() - cached.timestamp < this.DATA_CACHE_TTL) {
      return cached.memberships;
    }

    // Get club teams first (using cache)
    const clubTeams = await this.getClubTeamsWithCache(clubId, type, season);

    const memberships = await EventEntry.findAll({
      attributes: ["id", "teamId", "subEventId", "meta"],
      where: {
        teamId: clubTeams.map((t) => t.id),
        subEventId: subEventIds,
      },
    });

    this.membershipCache.set(cacheKey, {
      memberships,
      timestamp: Date.now(),
    });

    return memberships;
  }

  override async fetchData(args: {
    teamId: string;
    encounterId: string;

    systemId?: string;

    single1?: string;
    single2?: string;
    single3?: string;
    single4?: string;

    double1?: string[];
    double2?: string[];
    double3?: string[];
    double4?: string[];

    subtitudes?: string[];

    /** See {@link ValidateOptions.readOtherLineUps}. Part of the data cache key. */
    readOtherLineUps?: boolean;
    /** See {@link ValidateOptions.readOpponentLineUp}. Part of the data cache key. */
    readOpponentLineUp?: boolean;
  }): Promise<AssemblyValidationData> {
    const idPlayers = (
      [
        args.single1,
        args.single2,
        args.single3,
        args.single4,
        ...(args.double1?.flat(1) ?? []),
        ...(args.double2?.flat(1) ?? []),
        ...(args.double3?.flat(1) ?? []),
        ...(args.double4?.flat(1) ?? []),
      ] as Array<string | null | undefined>
    )
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      .map((p) => p.trim())
      .filter((p) => IsUUID(p));

    const idSubs = (args.subtitudes ?? [])
      .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
      .map((p) => p.trim())
      .filter((p) => IsUUID(p));

    // Parallelize initial data fetching
    const [team, encounter, system] = await Promise.all([
      IsUUID(args.teamId)
        ? Team.findByPk(args.teamId, {
            attributes: ["id", "name", "type", "teamNumber", "clubId", "link", "season"],
          })
        : Team.findOne({
            where: { slug: args.teamId },
            attributes: ["id", "name", "type", "teamNumber", "clubId", "link", "season"],
          }),
      EncounterCompetition.findByPk(args.encounterId),
      args.systemId !== null && args.systemId !== undefined
        ? RankingSystem.findByPk(args.systemId)
        : RankingSystem.findOne({ where: { primary: true } }),
    ]);

    if (!team) {
      throw new NotFoundException("Team not found");
    }
    if (!team.season || !team.clubId || !team.type) {
      // A stored team without these is broken data, not caller input: keep it internal.
      throw new Error(`Team ${team.id} is missing its season, club or type`);
    }
    if (!system) {
      // A system the caller named is their input; a missing primary system is our fault.
      if (args.systemId) throw new NotFoundException(`Ranking system not found: ${args.systemId}`);
      throw new Error("No primary ranking system");
    }

    const drawAndSubEvent = await this.getDrawAndSubEvent(encounter || undefined, team);

    const { draw, subEvent } = drawAndSubEvent;

    if (!subEvent) {
      // Without an encounter, the team has no entry this season: the caller's choice.
      if (!encounter) throw new NotFoundException("SubEvent not found");
      // The encounter's draw without a sub-event is broken data: keep it internal.
      throw new Error(`SubEvent not found for encounter ${encounter.id}`);
    }

    const event = await subEvent.getEventCompetition({
      attributes: ["id", "season", "type"],
    });

    if (!event) {
      throw new Error("Event not found");
    }

    // Parallelize complex data fetching with caching
    const [sameYearSubEvents, clubTeams] = await Promise.all([
      this.getSeasonSubEventsWithCache(event.season),
      this.getClubTeamsWithCache(team.clubId, team.type, event.season),
    ]);

    // Get memberships with caching
    const subEventIds = sameYearSubEvents
      .map((e) => e.subEventCompetitions?.map((s) => s.id))
      .flat(1) as string[];

    const memberships = await this.getMembershipsWithCache(
      team.clubId,
      event.season,
      team.type,
      subEventIds
    );

    // Filter memberships
    const filteredMemberships = memberships.filter((m) =>
      bindsBasePlayers(
        { teamNumber: team.teamNumber, subEventId: subEvent.id },
        {
          teamNumber: clubTeams.find((t) => t.id === m.teamId)?.teamNumber,
          subEventId: m.subEventId,
        }
      )
    );

    // Process meta data
    let meta = filteredMemberships.find((m) => m.teamId == args.teamId)?.meta;
    if (!meta) {
      meta = {};
    }
    if (!meta?.competition) {
      meta.competition = { players: [] };
    }

    meta.competition.players = getBestPlayers(
      team.type,
      meta.competition.players,
      system.amountOfLevels
    ) as EntryCompetitionPlayer[];

    const otherMeta = (filteredMemberships
      .filter((m) => m.teamId !== args.teamId)
      .map((m) => m.meta) ?? []) as MetaEntry[];

    // The ranking on the playing date orders the players (BAD-407, A4). Once the encounter has
    // started, a saved line-up keeps the date it was checked against before the start, also
    // when the encounter is finished on a later date (C320 art. 72§3, BAD-456).
    const now = new Date();
    const ownAssembly =
      encounter && hasEncounterStarted(encounter, now)
        ? await Assembly.findOne({
            where: { encounterId: encounter.id, teamId: team.id },
            attributes: ["id", "rankingDate"],
            // Older encounters can have several rows per team: the newest wins.
            order: [["updatedAt", "DESC"]],
          })
        : null;
    const orderRankingDate = savedLineUpOrderRankingDate(
      encounter?.date,
      ownAssembly?.rankingDate,
      now
    );

    // Parallelize player data fetching
    const lineUpIds = [...idPlayers, ...idSubs];
    // The opponent's saved line-up, for pairs that would meet twice (BAD-461)
    const opponentTeamId =
      encounter?.homeTeamId === team.id
        ? encounter?.awayTeamId
        : encounter?.awayTeamId === team.id
          ? encounter?.homeTeamId
          : undefined;

    const [players, subs, orderPlaces, club, clubMemberships, opponentAssembly, otherLineUps] =
      await Promise.all([
        idPlayers.length > 0
          ? this.fetchPlayersWithRankings(idPlayers, system, event.season)
          : Promise.resolve([]),
        idSubs && idSubs.length > 0
          ? this.fetchSubstitutePlayers(idSubs, system, event.season)
          : Promise.resolve([]),
        lineUpIds.length > 0
          ? findLatestRankingPlaces({
              playerIds: lineUpIds,
              systemId: system.id,
              onOrBefore: orderRankingDate,
            })
          : Promise.resolve(new Map()),
        // Club membership on the day of the encounter (BAD-460); without a
        // date there is nothing to check.
        encounter?.date
          ? Club.findByPk(team.clubId, { attributes: ["id", "name"], paranoid: false })
          : null,
        encounter?.date && lineUpIds.length > 0
          ? ClubPlayerMembership.findAll({
              where: { playerId: lineUpIds },
              include: [{ model: Club, attributes: ["id", "name"], paranoid: false }],
              // The newest membership names the player's club in the warning.
              order: [["start", "DESC"]],
            })
          : Promise.resolve([] as ClubPlayerMembership[]),
        args.readOtherLineUps && args.readOpponentLineUp && encounter && opponentTeamId
          ? Assembly.findOne({
              where: { encounterId: encounter.id, teamId: opponentTeamId },
              attributes: ["id", "assembly"],
              // Older encounters can have several rows per team: the newest wins.
              order: [["updatedAt", "DESC"]],
            })
          : null,
        // The club's line-ups on the same day, for players on two (BAD-454)
        args.readOtherLineUps && encounter?.date && lineUpIds.length > 0
          ? this.fetchOtherLineUps(encounter, team)
          : Promise.resolve([] as OtherLineUp[]),
      ]);
    const opponentLineUp = opponentAssembly?.assembly;
    const membershipsByPlayer = new Map<string, ClubPlayerMembership[]>();
    for (const m of clubMemberships) {
      if (!m.playerId) continue;
      membershipsByPlayer.set(m.playerId, [...(membershipsByPlayer.get(m.playerId) ?? []), m]);
    }
    const orderLevels = new Map<string, DisciplineLevels>(
      [...players, ...subs].map((p) => [p.id, competitionLevels(orderPlaces.get(p.id), system)])
    );

    // The May levels decide the titular index, not the ranking on the playing date
    const playersWithRankings = players.map((p) => {
      const snapshotRanking = this.getSnapshotRanking(p, system);
      return {
        id: p.id,
        gender: p.gender,
        single: snapshotRanking.single,
        double: snapshotRanking.double,
        mix: snapshotRanking.mix,
      };
    });
    // Calculate team index
    const titularsTeam = getBestPlayersFromTeam(
      team.type,
      playersWithRankings,
      system.amountOfLevels
    );

    return {
      type: team.type,
      meta,
      otherMeta,
      teamIndex: titularsTeam.index,
      teamPlayers: (titularsTeam.players?.map((p) => players.find((pl) => pl.id === p.id)) ??
        []) as Player[],
      encounter: encounter || undefined,
      draw: draw || undefined,
      subEvent,
      event,
      team,
      system,
      orderLevels,
      orderRankingDate,
      club: club ?? undefined,
      memberships: membershipsByPlayer,
      opponentDoubles: opponentLineUp
        ? [
            opponentLineUp.double1,
            opponentLineUp.double2,
            opponentLineUp.double3,
            opponentLineUp.double4,
          ]
        : undefined,
      otherLineUps,
      single1: players.find((p) => p.id === args.single1),
      single2: players.find((p) => p.id === args.single2),
      single3: players.find((p) => p.id === args.single3),
      single4: players.find((p) => p.id === args.single4),
      double1: this.sortPlayersByRanking(
        players.filter((p) => args.double1?.flat(1)?.includes(p.id)),
        orderLevels,
        "double"
      ) as [Player, Player],
      double2: this.sortPlayersByRanking(
        players.filter((p) => args.double2?.flat(1)?.includes(p.id)),
        orderLevels,
        "double"
      ) as [Player, Player],
      double3: this.sortPlayersByRanking(
        players.filter((p) => args.double3?.flat(1)?.includes(p.id)),
        orderLevels,
        team.type === SubEventTypeEnum.MX ? "mix" : "double"
      ) as [Player, Player],
      double4: this.sortPlayersByRanking(
        players.filter((p) => args.double4?.flat(1)?.includes(p.id)),
        orderLevels,
        team.type === SubEventTypeEnum.MX ? "mix" : "double"
      ) as [Player, Player],
      subtitudes: subs,
    };
  }

  /**
   * The saved line-ups of the club's teams for the encounters on the same day
   * in Brussels as `encounter`, except the team's own line-up for it
   * (BAD-454). A player only plays competition for one club in a season, so
   * the club's teams are where a second line-up can be. Three queries, only
   * for an encounter with a date and a line-up with players.
   */
  private async fetchOtherLineUps(
    encounter: EncounterCompetition,
    team: Team
  ): Promise<OtherLineUp[]> {
    if (!encounter.date || !team.clubId) {
      return [];
    }
    const day = toCalendarDate(new Date(encounter.date));
    const { start, endExclusive } = brusselsDayRange({ from: day, to: day });

    const clubTeams = await Team.findAll({
      attributes: ["id", "name"],
      where: { clubId: team.clubId, season: team.season },
    });
    const clubTeamIds = clubTeams.map((t) => t.id);
    if (clubTeamIds.length === 0) {
      return [];
    }

    const encounters = await EncounterCompetition.findAll({
      attributes: ["id", "date", "homeTeamId", "awayTeamId"],
      where: {
        date: { [Op.gte]: start, [Op.lt]: endExclusive },
        [Op.or]: [{ homeTeamId: clubTeamIds }, { awayTeamId: clubTeamIds }],
      },
      include: [
        { model: Team, as: "home", attributes: ["id", "name"], paranoid: false },
        { model: Team, as: "away", attributes: ["id", "name"], paranoid: false },
      ],
    });
    if (encounters.length === 0) {
      return [];
    }

    const assemblies = await Assembly.findAll({
      attributes: ["id", "encounterId", "teamId", "assembly", "updatedAt"],
      where: { encounterId: encounters.map((e) => e.id), teamId: clubTeamIds },
      // Older encounters can have several rows per team: the newest wins.
      order: [["updatedAt", "DESC"]],
    });

    const seen = new Set<string>();
    const lineUps: OtherLineUp[] = [];
    for (const row of assemblies) {
      const key = `${row.encounterId}|${row.teamId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (row.encounterId === encounter.id && row.teamId === team.id) continue;

      const other = encounters.find((e) => e.id === row.encounterId);
      const clubTeam = clubTeams.find((t) => t.id === row.teamId);
      if (!other?.date || !clubTeam) continue;

      const date = new Date(other.date);
      lineUps.push({
        encounterId: other.id,
        date,
        time: moment(date).tz(BRUSSELS_TIME_ZONE).format("HH:mm"),
        home: other.home ? { id: other.home.id, name: other.home.name } : undefined,
        away: other.away ? { id: other.away.id, name: other.away.name } : undefined,
        team: { id: clubTeam.id, name: clubTeam.name },
        playerIds: lineUpPlayers(row.assembly),
      });
    }
    return lineUps;
  }

  private async getDrawAndSubEvent(
    encounter: EncounterCompetition | undefined,
    team: Team
  ): Promise<{ draw: DrawCompetition | null; subEvent: SubEventCompetition | null }> {
    let draw: DrawCompetition | null = null;
    let subEvent: SubEventCompetition | null = null;

    if (encounter) {
      draw = await encounter.getDrawCompetition({
        attributes: ["id", "name", "subeventId"],
      });
      subEvent = await draw?.getSubEventCompetition({
        attributes: ["id", "eventId", "eventType", "minBaseIndex", "maxBaseIndex", "maxLevel"],
      });
    } else {
      const entry = await team.getEntry();
      draw = await entry?.getDrawCompetition();
      subEvent = await entry?.getSubEventCompetition();
    }

    return { draw, subEvent };
  }

  /**
   * OPTIMIZATION: Fetch players with batched query and caching
   */
  private async fetchPlayersWithRankings(
    idPlayers: string[],
    system: RankingSystem,
    season: number
  ): Promise<Player[]> {
    if (!idPlayers || idPlayers.length === 0) {
      return [];
    }

    // Batch fetch all players (checks cache internally)
    return this.batchFetchPlayersWithCache(idPlayers, system, season);
  }

  /**
   * OPTIMIZATION: Fetch substitute players with batched query and caching
   */
  private async fetchSubstitutePlayers(
    idSubs: string[],
    system: RankingSystem,
    season: number
  ): Promise<Player[]> {
    if (!idSubs || idSubs.length === 0) {
      return [];
    }

    // Batch fetch all substitute players (checks cache internally)
    return this.batchFetchPlayersWithCache(idSubs, system, season);
  }

  /**
   * Orders the two players of a doubles pair, best first, by the ranking on
   * the playing date (BAD-407, A4), the same levels `PlayerOrderRule` checks.
   */
  private sortPlayersByRanking(
    players: Player[],
    orderLevels: Map<string, DisciplineLevels>,
    rankingType: "single" | "double" | "mix"
  ): Player[] {
    const level = (player: Player) => orderLevels.get(player.id)?.[rankingType] ?? 12;
    return players.sort((a, b) => level(a) - level(b));
  }

  /**
   * Log current cache memory usage (rate-limited to avoid performance impact)
   */
  private logCacheMemoryUsage(): void {
    const now = Date.now();
    // Rate limit: only log every CACHE_LOG_INTERVAL seconds
    if (now - this.lastCacheLogTime < this.CACHE_LOG_INTERVAL) {
      return;
    }
    this.lastCacheLogTime = now;

    const memoryUsage = process.memoryUsage();
    const heapUsedMB = Math.round(memoryUsage.heapUsed / 1024 / 1024);
    const totalCacheSize =
      this.playerCache.size +
      this.clubTeamsCache.size +
      this.seasonSubEventsCache.size +
      this.membershipCache.size;
    this._logger.debug(
      `🧠 [CACHE] Memory - Heap: ${heapUsedMB}MB, Caches: ${this.playerCache.size}p + ${this.clubTeamsCache.size}c + ${this.seasonSubEventsCache.size}s + ${this.membershipCache.size}m = ${totalCacheSize} total`
    );
  }

  /**
   * Validate the assembly
   *
   * @param assembly Assembly configuaration
   * @returns Whether the assembly is valid or not
   */
  override async validate(
    args: {
      teamId: string;
      encounterId: string;

      systemId?: string;

      single1?: string;
      single2?: string;
      single3?: string;
      single4?: string;

      double1?: string[];
      double2?: string[];
      double3?: string[];
      double4?: string[];

      subtitudes?: string[];
    },
    runFor?: {
      playerId?: string;
      teamId?: string;
      clubId?: string;
    },
    options: ValidateOptions = {}
  ) {
    // In the arguments, so a check with other line-ups is cached apart from one without.
    const data = await super.validate(
      {
        ...args,
        readOtherLineUps: options.readOtherLineUps === true,
        readOpponentLineUp: options.readOpponentLineUp === true,
      },
      { ...runFor, teamId: args.teamId }
    );

    // Log cache memory usage after each validation
    this.logCacheMemoryUsage();

    // National encounters follow C300, not the Flemish rules (C320) these
    // checks apply, and are not entered in Badman (Badminton Vlaanderen,
    // S4-V12). The line-up screen stays, without C320 findings (BAD-457).
    // Decided by the event's level, not the team type: the sync gives every
    // team whose name has no H, D or G the type NATIONAL, also in youth and
    // recreational competitions.
    const national = data.event?.type === LevelType.NATIONAL;

    return {
      valid: national ? true : data.valid,
      blocked: national ? false : data.blocked,
      errors: national ? [] : data.errors,
      warnings: national ? [] : data.warnings,
      validators: data.validators,
      systemId: data.system?.id,
      titularsIndex: data.teamIndex,
      titularsPlayerData: data.teamPlayers,
      baseTeamIndex: data.meta?.competition?.teamIndex,
      basePlayersData: data.meta?.competition?.players,
    } as AssemblyOutput;
  }
}
