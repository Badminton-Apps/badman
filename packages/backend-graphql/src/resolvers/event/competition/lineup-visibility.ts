import { forClub, holds, Permission } from "@badman/backend-authorization";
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
import DataLoader from "dataloader";
import { Op, WhereOptions } from "sequelize";

// Who may see a team's line-up for an encounter, and from when. The rule itself is described in
// docs/lineup-visibility-rules.md; this file is the only code that applies it, and every read
// path goes through it.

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

/** The encounter fields the rule reads. */
export const ENCOUNTER_ATTRIBUTES = [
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
  return (await resolveLineupAccessForAll(user, [encounter], now))[0];
}

/**
 * Applies the rule for one caller and a list of encounters with one query per kind (teams,
 * memberships, saved line-ups), whatever the number of encounters.
 */
async function resolveLineupAccessForAll(
  user: Viewer,
  encounters: readonly LineupEncounter[],
  now: Date = new Date(),
  { ownSideOnly = false }: { ownSideOnly?: boolean } = {}
): Promise<LineupAccess[]> {
  if (!user?.id) return encounters.map(() => NO_ACCESS);
  const userId = user.id;

  if (await holds(user, Permission.ChangeAnyEncounter, Permission.EditAnyClub)) {
    return encounters.map(() => FULL_ACCESS);
  }

  const teamIds = [
    ...new Set(
      encounters
        .flatMap((encounter) => [encounter.homeTeamId, encounter.awayTeamId])
        .filter((id): id is string => !!id)
    ),
  ];
  const [teams, memberships, lineups] =
    teamIds.length === 0
      ? [[], [], []]
      : await Promise.all([
          Team.findAll({
            attributes: ["id", "clubId", "captainId"],
            where: { id: { [Op.in]: teamIds } },
          }),
          TeamPlayerMembership.findAll({
            attributes: ["teamId"],
            where: {
              playerId: userId,
              teamId: { [Op.in]: teamIds },
              [Op.or]: [{ end: null }, { end: { [Op.gte]: now } }],
            },
          }),
          Assembly.findAll({
            attributes: [
              "encounterId",
              "teamId",
              "captainId",
              "assembly",
              "startCaptainId",
              "startAssembly",
            ],
            where: {
              encounterId: { [Op.in]: encounters.map((encounter) => encounter.id) },
              teamId: { [Op.in]: teamIds },
            },
          }),
        ]);
  const teamById = new Map(teams.map((team) => [team.id, team]));
  const memberOf = new Set(memberships.map((membership) => membership.teamId));

  const belongsTo = async (
    encounter: LineupEncounter,
    teamId: string | undefined,
    tempCaptainId: string | undefined
  ) => {
    const team = teamId ? teamById.get(teamId) : undefined;
    if (!team) return false;
    if (userId === team.captainId || userId === tempCaptainId) return true;
    if (memberOf.has(team.id)) return true;
    // Someone placed in a team's saved line-up is part of that team for this encounter, also
    // without a membership (a player on loan, the captain of the day).
    const placed = lineups.some(
      (lineup) =>
        lineup.encounterId === encounter.id &&
        lineup.teamId === team.id &&
        isInLineup(userId, lineup)
    );
    if (placed) return true;
    return holds(
      user,
      forClub(team.clubId, Permission.EditTeam),
      forClub(team.clubId, Permission.EnterResults)
    );
  };

  return Promise.all(
    encounters.map(async (encounter) => {
      const revealAt = lineupRevealAt(encounter);
      const started = !ownSideOnly && !!revealAt && now >= revealAt;
      // The home side appoints the game leader, so the game leader sees both line-ups from the
      // planned start only, like the opposing team and like the game leader's other rights.
      if (started && userId === encounter.gameLeaderId) return FULL_ACCESS;

      const home = await belongsTo(encounter, encounter.homeTeamId, encounter.tempHomeCaptainId);
      const away = await belongsTo(encounter, encounter.awayTeamId, encounter.tempAwayCaptainId);
      if (!home && !away) return NO_ACCESS;
      return started ? FULL_ACCESS : { home, away };
    })
  );
}

/** In the saved line-up, or in the line-up from the start that a change after the start kept. */
function isInLineup(
  playerId: string,
  lineup: Pick<Assembly, "captainId" | "assembly" | "startCaptainId" | "startAssembly">
) {
  if (lineup.captainId === playerId || lineup.startCaptainId === playerId) return true;
  return [lineup.assembly, lineup.startAssembly].some((data) => {
    const slots = Object.values((data ?? {}) as AssemblyData) as (string | string[] | undefined)[];
    return slots.flat().includes(playerId);
  });
}

// One loader per caller. The key is the request's user object, which is built per request, so
// nothing is shared between requests or callers. The loader answers every encounter asked for
// in the same tick together and keeps each answer for the rest of the request, so a list of
// encounters costs one query per kind instead of a few per row.
interface AccessLoader {
  loader: DataLoader<string, LineupAccess>;
  /** Encounters a caller already had at hand, so they are not loaded again. */
  known: Map<string, LineupEncounter>;
}
const accessLoaders = new WeakMap<object, AccessLoader>();

function accessLoaderFor(user: NonNullable<Viewer>): AccessLoader {
  let entry = accessLoaders.get(user);
  if (!entry) {
    const known = new Map<string, LineupEncounter>();
    const loader = new DataLoader<string, LineupAccess>(async (ids) => {
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length > 0) {
        const rows = await EncounterCompetition.findAll({
          attributes: ENCOUNTER_ATTRIBUTES,
          where: { id: { [Op.in]: missing } },
        });
        for (const row of rows) known.set(row.id, row);
      }
      const found = ids.map((id) => known.get(id)).filter((row): row is LineupEncounter => !!row);
      const access = await resolveLineupAccessForAll(user, found);
      const byId = new Map(found.map((row, index) => [row.id, access[index]]));
      return ids.map((id) => byId.get(id) ?? NO_ACCESS);
    });
    entry = { loader, known };
    accessLoaders.set(user, entry);
  }
  return entry;
}

/**
 * Which side's line-up `user` may see for an encounter. Pass the encounter when it is at hand,
 * or only its id to have it loaded.
 */
export function getLineupAccess(
  user: Viewer,
  encounter: LineupEncounter | string
): Promise<LineupAccess> {
  if (!user?.id) return Promise.resolve(NO_ACCESS);

  const { loader, known } = accessLoaderFor(user);
  if (typeof encounter === "string") return loader.load(encounter);
  if (!known.has(encounter.id)) known.set(encounter.id, encounter);
  return loader.load(encounter.id);
}

/**
 * The side `user` belongs to for an encounter: their team, a team admin of its club, or a global
 * admin for both. The access the rule gives before the planned start, so without what the
 * opposing team and the game leader see from the start. For checks that read the other saved
 * line-ups of a team's own club (BAD-454), which the opposing team must not see at any time.
 * Not batched: one call per request.
 */
export async function getOwnSideAccess(
  user: Viewer,
  encounter: LineupEncounter
): Promise<LineupAccess> {
  if (!user?.id) return NO_ACCESS;
  return (await resolveLineupAccessForAll(user, [encounter], new Date(), { ownSideOnly: true }))[0];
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
