import {
  Assembly,
  EncounterChange,
  EncounterChangeDate,
  Game,
  GamePlayerMembership,
  Location,
  Player,
  RankingPoint,
} from "@badman/backend-database";
import { GameLinkType } from "@badman/utils";
import { Injectable, Scope } from "@nestjs/common";
import DataLoader from "dataloader";
import { Op } from "sequelize";
import { groupByKey, PlainFilter, plainFilterKey, reindexByKey } from "./dataloader-helpers";

/** A game's player together with their membership row (team, position, levels). */
export interface GamePlayer {
  player: Player;
  membership: GamePlayerMembership;
}

/**
 * Request-scoped DataLoaders for the fields of an encounter list (BAD-415, S2
 * research B1). An `Encounters` request for one club month used to run about
 * 1,060 queries for 50 encounters: one or more per field per row. Each loader
 * collects the lookups of one tick and runs one query for all of them. The
 * instance is discarded at request end, so nothing is cached across requests.
 *
 * Each method returns what the per-row getter it replaces returned: the same
 * rows, with the same filter (competition games only, newest change first).
 */
@Injectable({ scope: Scope.REQUEST })
export class EncounterListLoaderService {
  private readonly locations = new DataLoader<string, Location | null>(async (ids) =>
    reindexByKey(ids, await Location.findAll({ where: { id: { [Op.in]: [...ids] } } }), (l) => l.id)
  );

  private readonly gamesByEncounter = new DataLoader<string, Game[]>(async (ids) =>
    groupByKey(
      ids,
      await Game.findAll({
        where: { linkId: { [Op.in]: [...ids] }, linkType: GameLinkType.COMPETITION },
      }),
      (g) => g.linkId
    )
  );

  private readonly playersByGame = new DataLoader<string, GamePlayer[]>(async (ids) => {
    const memberships = await GamePlayerMembership.findAll({
      where: { gameId: { [Op.in]: [...ids] } },
    });
    const playerIds = [...new Set(memberships.map((m) => m.playerId).filter(Boolean))] as string[];
    const players =
      playerIds.length === 0 ? [] : await Player.findAll({ where: { id: { [Op.in]: playerIds } } });
    const playerById = new Map(players.map((p) => [p.id, p]));
    const rows: (GamePlayer & { gameId?: string })[] = [];
    for (const membership of memberships) {
      // The old getPlayers() joined Players, so a membership without a player
      // never showed up.
      const player = membership.playerId ? playerById.get(membership.playerId) : undefined;
      if (player) {
        rows.push({ player, membership, gameId: membership.gameId });
      }
    }
    return groupByKey(ids, rows, (r) => r.gameId).map((list) =>
      list.map(({ player, membership }) => ({ player, membership }))
    );
  });

  // Keyed by "<filter>\u0000<gameId>": one query per distinct plain filter.
  private readonly pointsByGame = new DataLoader<string, RankingPoint[]>(async (keys) => {
    const byFilter = new Map<string, string[]>();
    for (const key of keys) {
      const [filter, gameId] = key.split("\u0000");
      byFilter.set(filter, [...(byFilter.get(filter) ?? []), gameId]);
    }
    const results = new Map<string, RankingPoint[]>();
    for (const [filter, gameIds] of byFilter) {
      const where = Object.fromEntries(JSON.parse(filter) as [string, unknown][]);
      const byGame = { gameId: { [Op.in]: gameIds } };
      const rows = await RankingPoint.findAll({
        where: Object.keys(where).length === 0 ? byGame : { [Op.and]: [where, byGame] },
      });
      groupByKey(gameIds, rows, (r) => r.gameId).forEach((list, i) =>
        results.set(`${filter}\u0000${gameIds[i]}`, list)
      );
    }
    return keys.map((key) => results.get(key) ?? []);
  });

  private readonly latestChangeByEncounter = new DataLoader<string, EncounterChange | null>(
    async (ids) =>
      // Oldest first, so reindexByKey (last one wins) keeps the newest change.
      reindexByKey(
        ids,
        await EncounterChange.findAll({
          where: { encounterId: { [Op.in]: [...ids] } },
          // id breaks ties on createdAt, mirroring _getLatestEncounterChange.
          order: [
            ["createdAt", "ASC"],
            ["id", "ASC"],
          ],
        }),
        (c) => c.encounterId
      )
  );

  private readonly datesByChange = new DataLoader<string, EncounterChangeDate[]>(async (ids) =>
    groupByKey(
      ids,
      await EncounterChangeDate.findAll({ where: { encounterChangeId: { [Op.in]: [...ids] } } }),
      (d) => d.encounterChangeId
    )
  );

  private readonly assembliesByEncounter = new DataLoader<string, Assembly[]>(async (ids) =>
    groupByKey(
      ids,
      await Assembly.findAll({ where: { encounterId: { [Op.in]: [...ids] } } }),
      (a) => a.encounterId
    )
  );

  location(id: string | null | undefined): Promise<Location | null> {
    return id ? this.locations.load(id) : Promise.resolve(null);
  }

  /** The encounter's competition games, like `encounter.getGames()`. */
  games(encounterId: string): Promise<Game[]> {
    return this.gamesByEncounter.load(encounterId);
  }

  /** The game's players with their membership, like `game.getPlayers()`. */
  gamePlayers(gameId: string): Promise<GamePlayer[]> {
    return this.playersByGame.load(gameId);
  }

  /** The game's ranking points, optionally narrowed by a plain filter such as `{ systemId }`. */
  rankingPoints(gameId: string, where: PlainFilter = {}): Promise<RankingPoint[]> {
    return this.pointsByGame.load(`${plainFilterKey(where)}\u0000${gameId}`);
  }

  /** The encounter's newest change request, or null. */
  latestChange(encounterId: string): Promise<EncounterChange | null> {
    return this.latestChangeByEncounter.load(encounterId);
  }

  changeDates(encounterChangeId: string): Promise<EncounterChangeDate[]> {
    return this.datesByChange.load(encounterChangeId);
  }

  assemblies(encounterId: string): Promise<Assembly[]> {
    return this.assembliesByEncounter.load(encounterId);
  }
}
