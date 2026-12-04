import { Op } from "sequelize";

/** The key the player calendar filters on: a player in one of the encounter's games. */
const GAME_PLAYER_KEY = "$games.players.id$";

type Node = unknown;

const isPlainObject = (node: Node): node is Record<string | symbol, unknown> => {
  if (node === null || typeof node !== "object") {
    return false;
  }
  const prototype = Object.getPrototypeOf(node);
  return prototype === Object.prototype || prototype === null;
};

// Only real ids are rewritten: anything else keeps the join and fails or
// matches exactly as before, and nothing but a UUID reaches the SQL literal.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isIdList = (value: Node): value is string | string[] =>
  (typeof value === "string" && UUID.test(value)) ||
  (Array.isArray(value) &&
    value.length > 0 &&
    value.every((id) => typeof id === "string" && UUID.test(id)));

/** A games include reference: "$games.x$" or "$games->players.x$" (and without "$" in Op.col). */
const GAMES_KEY = /^\$games(\.|->)/;
const GAMES_COLUMN = /^\$?games(\.|->)/;

/**
 * Replaces the "$games.players.id$" filter (one player id or a list) with
 * `id IN (<subquery>)`, at any depth of a where that `queryFixer` already
 * converted (BAD-414, S2 research C3, second part). Without it, the filter
 * needs a join with games and players, which multiplies every encounter by its
 * games and players. Forms it does not understand stay as they are, so the
 * caller keeps the join for them. Nothing under `Op.not` is rewritten: there
 * the subquery would also match encounters without games. Returns a copy; the
 * input is not changed. Use the result only when `referencesGames` is false
 * for it, so that no remaining games condition needs the join.
 */
export function gamePlayerFilterAsSubquery<T>(
  where: T,
  subquery: (playerIds: string[]) => unknown
): T {
  const rewrite = (node: Node): Node => {
    if (Array.isArray(node)) {
      return node.map(rewrite);
    }
    if (!isPlainObject(node)) {
      return node;
    }
    const canReplace = isIdList(node[GAME_PLAYER_KEY]) && !("id" in node);
    const result: Record<string | symbol, unknown> = {};
    for (const key of Reflect.ownKeys(node)) {
      const value = node[key];
      if (key === Op.not) {
        result[key] = value;
      } else if (key === GAME_PLAYER_KEY && canReplace) {
        result["id"] = {
          [Op.in]: subquery(typeof value === "string" ? [value] : (value as string[])),
        };
      } else {
        result[key] = rewrite(value);
      }
    }
    return result;
  };
  return rewrite(where) as T;
}

/** Whether a converted where still refers to the games include anywhere. */
export function referencesGames(where: Node): boolean {
  if (Array.isArray(where)) {
    return where.some(referencesGames);
  }
  if (!isPlainObject(where)) {
    return false;
  }
  return Reflect.ownKeys(where).some((key) => {
    const value = where[key];
    if (typeof key === "string" && GAMES_KEY.test(key)) {
      return true;
    }
    if (key === Op.col && typeof value === "string" && GAMES_COLUMN.test(value)) {
      return true;
    }
    return referencesGames(value);
  });
}

/** Whether a list order sorts on a column of the games include, so it needs the join. */
export function orderReferencesGames(order: { field: string }[] | undefined): boolean {
  return (order ?? []).some(({ field }) => GAMES_COLUMN.test(field));
}
