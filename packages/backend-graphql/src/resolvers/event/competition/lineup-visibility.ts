import {
  Assembly,
  AssemblyData,
  EncounterCompetition,
  Game,
  Player,
  Team,
  TeamPlayerMembership,
} from "@badman/backend-database";
import { GameLinkType } from "@badman/utils";
import { Op, WhereOptions } from "sequelize";

// Who may see a team's line-up for an encounter, and from when. This file is the single place
// that holds the rule; every read path goes through it.
//
// The rule (proposed, awaiting confirmation by Badminton Vlaanderen):
//  - A played game (it has a result) is public, like every other result.
//  - Until then a team's line-up is visible to that team (captain, temporary captain, players
//    and whoever is in the saved line-up), the team admins of its club, global admins and the
//    encounter's game leader.
//  - From the reveal moment (the planned start) the opposing team sees it too.
//  - Callers without a player profile never see a line-up that has not been played.

/** Which side's line-up a caller may see. */
export interface LineupAccess {
  home: boolean;
  away: boolean;
}

type Viewer = Pick<Player, "id" | "hasAnyPermission"> | null | undefined;

type LineupEncounter = Pick<
  EncounterCompetition,
  | "id"
  | "date"
  | "homeTeamId"
  | "awayTeamId"
  | "gameLeaderId"
  | "tempHomeCaptainId"
  | "tempAwayCaptainId"
>;

const ENCOUNTER_ATTRIBUTES = [
  "id",
  "date",
  "homeTeamId",
  "awayTeamId",
  "gameLeaderId",
  "tempHomeCaptainId",
  "tempAwayCaptainId",
];

const NO_ACCESS: LineupAccess = Object.freeze({ home: false, away: false });
const FULL_ACCESS: LineupAccess = Object.freeze({ home: true, away: true });

/** A game with a result is public. */
export function isGamePlayed(game: Pick<Game, "winner">): boolean {
  return game.winner != null && game.winner !== 0;
}

/** The moment the opposing team may see a line-up: the planned start of the encounter. */
export function lineupRevealAt(encounter: Pick<EncounterCompetition, "date">): Date | null {
  return encounter.date ? new Date(encounter.date) : null;
}

/** Applies the rule for one caller and one encounter. Prefer {@link getLineupAccess}. */
export async function resolveLineupAccess(
  user: Viewer,
  encounter: LineupEncounter,
  now: Date = new Date()
): Promise<LineupAccess> {
  if (!user?.id) return NO_ACCESS;

  if (user.id === encounter.gameLeaderId) return FULL_ACCESS;
  if (await user.hasAnyPermission(["change-any:encounter", "edit-any:club"])) return FULL_ACCESS;

  const teamIds = [encounter.homeTeamId, encounter.awayTeamId].filter((id): id is string => !!id);
  if (teamIds.length === 0) return NO_ACCESS;

  const teams = await Team.findAll({
    attributes: ["id", "clubId", "captainId"],
    where: { id: { [Op.in]: teamIds } },
  });
  const memberships = await TeamPlayerMembership.findAll({
    attributes: ["teamId"],
    where: {
      playerId: user.id,
      teamId: { [Op.in]: teamIds },
      [Op.or]: [{ end: null }, { end: { [Op.gte]: now } }],
    },
  });
  const memberOf = new Set(memberships.map((membership) => membership.teamId));

  // Someone placed in a team's saved line-up is part of that team for this encounter, also
  // without a membership (a player on loan, the captain of the day).
  const lineups = await Assembly.findAll({
    attributes: ["teamId", "captainId", "assembly"],
    where: { encounterId: encounter.id, teamId: { [Op.in]: teamIds } },
  });
  for (const lineup of lineups) {
    if (lineup.teamId && isInLineup(user.id, lineup)) memberOf.add(lineup.teamId);
  }

  const belongsTo = async (teamId: string | undefined, tempCaptainId: string | undefined) => {
    const team = teams.find((t) => t.id === teamId);
    if (!team) return false;
    if (user.id === team.captainId || user.id === tempCaptainId) return true;
    if (memberOf.has(team.id)) return true;
    return user.hasAnyPermission([`${team.clubId}_edit:team`, `${team.clubId}_enter:results`]);
  };

  const home = await belongsTo(encounter.homeTeamId, encounter.tempHomeCaptainId);
  const away = await belongsTo(encounter.awayTeamId, encounter.tempAwayCaptainId);
  if (!home && !away) return NO_ACCESS;

  const revealAt = lineupRevealAt(encounter);
  if (revealAt && now >= revealAt) return FULL_ACCESS;

  return { home, away };
}

function isInLineup(playerId: string, lineup: Pick<Assembly, "captainId" | "assembly">) {
  if (lineup.captainId === playerId) return true;
  const slots = Object.values((lineup.assembly ?? {}) as AssemblyData) as (
    | string
    | string[]
    | undefined
  )[];
  return slots.flat().includes(playerId);
}

// One answer per caller and encounter. The key is the request's user object, which is built
// per request, so nothing is shared between requests or callers.
const accessCache = new WeakMap<object, Map<string, Promise<LineupAccess>>>();

/**
 * Which side's line-up `user` may see for an encounter. Pass the encounter when it is at hand,
 * or only its id to have it loaded.
 */
export function getLineupAccess(
  user: Viewer,
  encounter: LineupEncounter | string
): Promise<LineupAccess> {
  if (!user?.id) return Promise.resolve(NO_ACCESS);

  const encounterId = typeof encounter === "string" ? encounter : encounter.id;
  let perUser = accessCache.get(user);
  if (!perUser) {
    perUser = new Map();
    accessCache.set(user, perUser);
  }

  let access = perUser.get(encounterId);
  if (!access) {
    access = (async () => {
      const row =
        typeof encounter === "string"
          ? await EncounterCompetition.findByPk(encounter, { attributes: ENCOUNTER_ATTRIBUTES })
          : encounter;
      return row ? resolveLineupAccess(user, row) : NO_ACCESS;
    })();
    perUser.set(encounterId, access);
  }
  return access;
}

/**
 * Which side's players of a game `user` may see. Played games and games outside the
 * competition (tournaments) are public.
 */
export async function getGameLineupAccess(
  user: Viewer,
  game: Pick<Game, "winner" | "linkType" | "linkId">
): Promise<LineupAccess> {
  if (isGamePlayed(game)) return FULL_ACCESS;
  // A game loaded without its link type is treated as a competition game, not as public.
  if (game.linkType && game.linkType !== GameLinkType.COMPETITION) return FULL_ACCESS;
  if (!game.linkId) return NO_ACCESS;
  return getLineupAccess(user, game.linkId);
}

/** Whether the player on `side` of a game (1 = home, 2 = away) is visible under `access`. */
export function canSeeSide(access: LineupAccess, side: number | undefined | null): boolean {
  if (side === 1) return access.home;
  if (side === 2) return access.away;
  return access.home && access.away;
}

const PLAYED_WINNER = { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: 0 }] };

// `$games.players.id$` and Sequelize's own `$games->players.id$` name the same column.
const columnPath = (key: string) => key.replace(/->/g, ".");

/** Whether a caller's filter looks at the players of a game, e.g. `$players.id$`. */
export function filtersOnGamePlayers(where: unknown, playersPath: string): boolean {
  if (Array.isArray(where)) return where.some((item) => filtersOnGamePlayers(item, playersPath));
  if (!where || typeof where !== "object" || where instanceof Date) return false;

  return Reflect.ownKeys(where).some(
    (key) =>
      (typeof key === "string" && columnPath(key).startsWith(`$${playersPath}.`)) ||
      filtersOnGamePlayers((where as Record<string | symbol, unknown>)[key], playersPath)
  );
}

/**
 * Makes a caller's filter on the players of a game match played games only, so a list cannot
 * be searched through a line-up. `playersPath` and `winnerPath` are the paths from the queried
 * model, e.g. `games.players` and `games.winner` for a list of encounters.
 */
export function restrictPlayerFilterToPlayedGames<T extends WhereOptions | undefined>(
  where: T,
  playersPath: string,
  winnerPath: string
): T {
  const restrict = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(restrict);
    if (!node || typeof node !== "object" || node instanceof Date) return node;

    const rest: Record<string | symbol, unknown> = {};
    const onPlayers: Record<string, unknown>[] = [];
    for (const key of Reflect.ownKeys(node)) {
      const value = (node as Record<string | symbol, unknown>)[key];
      if (typeof key === "string" && columnPath(key).startsWith(`$${playersPath}.`)) {
        onPlayers.push({ [key]: value });
      } else {
        rest[key] = restrict(value);
      }
    }
    if (onPlayers.length === 0) return rest;

    return { [Op.and]: [rest, ...onPlayers, { [`$${winnerPath}$`]: PLAYED_WINNER }] };
  };

  return restrict(where) as T;
}
