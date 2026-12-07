import { Team, TeamPlayerMembership } from "@badman/backend-database";
import { Injectable, Scope } from "@nestjs/common";
import DataLoader from "dataloader";
import { Op } from "sequelize";
import { groupByKey } from "./dataloader-helpers";

/** A team as `player.getTeams()` returns it: with the player's membership attached. */
export type TeamOfPlayer = Team & { TeamPlayerMembership: TeamPlayerMembership };

/** A team filter made of plain column = value pairs, the only kind this loader batches. */
export type PlainTeamFilter = Record<string, string | number | boolean | null>;

const SEPARATOR = "\u0000";

/**
 * Request-scoped batching for a player list's `teams` field (BAD-415, S2
 * research B2). A club's players tab asked for each player's teams separately
 * (1,121 queries for the biggest club). Lookups with the same filter in one
 * tick become two queries: the players' memberships, then the matching teams.
 *
 * Each player gets their own shallow copy of a shared team, with that player's
 * membership as `TeamPlayerMembership`, like `player.getTeams()` returned.
 */
@Injectable({ scope: Scope.REQUEST })
export class PlayerTeamsLoaderService {
  private readonly loader = new DataLoader<string, TeamOfPlayer[]>((keys) => this.batch(keys));

  /**
   * Whether `where` is a plain filter on Team's own columns: no operators, lists
   * or nesting, and no "$association.column$" or "table.column" keys, which only
   * work inside the join that `player.getTeams()` builds.
   */
  static canBatch(where: unknown): where is PlainTeamFilter {
    if (where === null || typeof where !== "object" || Array.isArray(where)) {
      return false;
    }
    if (Object.getOwnPropertySymbols(where).length > 0) {
      return false;
    }
    return Object.entries(where).every(
      ([key, value]) =>
        !key.startsWith("$") &&
        !key.includes(".") &&
        (value === null ||
          typeof value === "string" ||
          typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value)))
    );
  }

  /** The player's teams matching `where`, like `player.getTeams({ where })`. */
  teams(playerId: string, where: PlainTeamFilter): Promise<TeamOfPlayer[]> {
    const filter = JSON.stringify(
      Object.keys(where)
        .sort()
        .map((key) => [key, where[key]])
    );
    return this.loader.load(`${filter}${SEPARATOR}${playerId}`);
  }

  private async batch(keys: readonly string[]): Promise<TeamOfPlayer[][]> {
    const byFilter = new Map<string, string[]>();
    for (const key of keys) {
      const [filter, playerId] = key.split(SEPARATOR);
      byFilter.set(filter, [...(byFilter.get(filter) ?? []), playerId]);
    }
    const results = new Map<string, TeamOfPlayer[]>();
    for (const [filter, playerIds] of byFilter) {
      const where = Object.fromEntries(JSON.parse(filter) as [string, unknown][]);
      const memberships = await TeamPlayerMembership.findAll({
        where: { playerId: { [Op.in]: playerIds } },
      });
      const teamIds = [...new Set(memberships.map((m) => m.teamId).filter(Boolean))] as string[];
      const teams =
        teamIds.length === 0
          ? []
          : // Op.and keeps a client id filter instead of overwriting it.
            await Team.findAll({ where: { [Op.and]: [where, { id: { [Op.in]: teamIds } }] } });
      const teamById = new Map(teams.map((team) => [team.id, team]));
      const rows: { playerId?: string; team: TeamOfPlayer }[] = [];
      for (const membership of memberships) {
        const team = membership.teamId ? teamById.get(membership.teamId) : undefined;
        if (team) {
          // Its own data per player, with the membership in dataValues too, so
          // get(), toJSON() and saves behave as on the instances getTeams() made.
          const internals = team as unknown as {
            dataValues: Record<string, unknown>;
            _previousDataValues: Record<string, unknown>;
          };
          const copy = Object.assign(Object.create(Object.getPrototypeOf(team)), team, {
            dataValues: { ...internals.dataValues, TeamPlayerMembership: membership },
            _previousDataValues: { ...internals._previousDataValues },
            _changed: new Set<string>(),
            TeamPlayerMembership: membership,
          }) as TeamOfPlayer;
          rows.push({ playerId: membership.playerId, team: copy });
        }
      }
      groupByKey(playerIds, rows, (row) => row.playerId).forEach((list, i) =>
        results.set(
          `${filter}${SEPARATOR}${playerIds[i]}`,
          list.map((row) => row.team)
        )
      );
    }
    return keys.map((key) => results.get(key) ?? []);
  }
}
