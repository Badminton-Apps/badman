import { Team, TeamPlayerMembership } from "@badman/backend-database";
import { Injectable, Scope } from "@nestjs/common";
import DataLoader from "dataloader";
import { Op } from "sequelize";
import {
  batchByFilter,
  filterKey,
  groupByKey,
  isPlainFilter,
  PlainFilter,
} from "./dataloader-helpers";

/**
 * A team as `player.getTeams()` returns it: with the player's membership attached. A team the
 * player captains without being on its list has none (BAD-497).
 */
export type TeamOfPlayer = Team & { TeamPlayerMembership: TeamPlayerMembership };

/** A team filter made of plain column = value pairs, the only kind this loader batches. */
export type PlainTeamFilter = PlainFilter;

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

  /** Whether `where` is a plain filter on Team's own columns (see isPlainFilter). */
  static canBatch(where: unknown): where is PlainTeamFilter {
    return isPlainFilter(where);
  }

  /** The player's teams matching `where`, like `player.getTeams({ where })`. */
  teams(playerId: string, where: PlainTeamFilter): Promise<TeamOfPlayer[]> {
    return this.loader.load(filterKey(where, playerId));
  }

  private batch(keys: readonly string[]): Promise<(TeamOfPlayer[] | Error)[]> {
    return batchByFilter(keys, async (where, playerIds) => {
      const memberships = await TeamPlayerMembership.findAll({
        where: { playerId: { [Op.in]: playerIds } },
      });
      const teamIds = [...new Set(memberships.map((m) => m.teamId).filter(Boolean))] as string[];
      const [teams, captained] = await Promise.all([
        teamIds.length === 0
          ? []
          : // Op.and keeps a client id filter instead of overwriting it.
            Team.findAll({ where: { [Op.and]: [where, { id: { [Op.in]: teamIds } }] } }),
        // The captain always sees their team, also when not on its player list (S1-V6, BAD-497).
        Team.findAll({ where: { [Op.and]: [where, { captainId: { [Op.in]: playerIds } }] } }),
      ]);
      const teamById = new Map(teams.map((team) => [team.id, team]));
      const rows: { playerId?: string; team: TeamOfPlayer }[] = [];
      const listed = new Set<string>();
      for (const membership of memberships) {
        const team = membership.teamId ? teamById.get(membership.teamId) : undefined;
        if (team) {
          rows.push({ playerId: membership.playerId, team: copyFor(team, membership) });
          listed.add(`${membership.playerId}:${team.id}`);
        }
      }
      for (const team of captained) {
        if (team.captainId && !listed.has(`${team.captainId}:${team.id}`)) {
          rows.push({ playerId: team.captainId, team: copyFor(team, undefined) });
        }
      }
      return groupByKey(playerIds, rows, (row) => row.playerId).map((list) =>
        list.map((row) => row.team)
      );
    });
  }
}

/**
 * Its own copy of a shared team per player, with that player's membership in dataValues too, so
 * get(), toJSON() and saves behave as on the instances getTeams() made. A team the player only
 * captains has no membership.
 */
function copyFor(team: Team, membership: TeamPlayerMembership | undefined): TeamOfPlayer {
  const internals = team as unknown as {
    dataValues: Record<string, unknown>;
    _previousDataValues: Record<string, unknown>;
  };
  return Object.assign(Object.create(Object.getPrototypeOf(team)), team, {
    dataValues: { ...internals.dataValues, TeamPlayerMembership: membership },
    _previousDataValues: { ...internals._previousDataValues },
    _changed: new Set<string>(),
    TeamPlayerMembership: membership,
  }) as TeamOfPlayer;
}
