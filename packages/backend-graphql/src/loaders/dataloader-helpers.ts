/**
 * Shared utilities for request-scoped DataLoader batch functions.
 *
 * Every DataLoader-style batch function in this folder MUST return an array
 * with the **same length** as its input keys and where **output[i] is the
 * row whose key === keys[i]** (or `null` if no such row exists). DataLoader
 * enforces the length invariant at runtime; the order invariant is silently
 * critical — getting it wrong returns the wrong row to the caller and can
 * leak data across users in concurrent requests.
 *
 * Use {@link reindexByKey} for the row → key mapping so the contract lives in
 * one tested place. Do NOT filter, sort, slice, or otherwise transform the
 * output of a batch function.
 */

/**
 * Re-index `rows` so the returned array lines up positionally with `keys`.
 *
 * @invariant Output array has the same length as `keys`.
 * @invariant Output[i] is the row whose `keyOf(row) === keys[i]`, or `null` if
 *   no such row exists in `rows`.
 *
 * @remarks
 * - If `rows` contains multiple entries with the same key, the **last** one
 *   wins (matches Sequelize `HasOne` semantics).
 * - Callers MUST NOT add `.filter` / `.sort` / `.slice` to the returned array
 *   — doing so breaks the DataLoader contract. Per-row filtering belongs in
 *   the field resolver via a separate query, not in a batch function.
 */
export function reindexByKey<K, V>(
  keys: readonly K[],
  rows: readonly V[],
  keyOf: (row: V) => K | null | undefined
): (V | null)[] {
  const map = new Map<K, V>();
  for (const row of rows) {
    const k = keyOf(row);
    if (k !== null && k !== undefined) {
      map.set(k, row);
    }
  }
  return keys.map((k) => map.get(k) ?? null);
}

/**
 * Group `rows` per key, lined up positionally with `keys`: output[i] holds every
 * row whose key === keys[i], in the order the rows arrived, or an empty array.
 * The one-to-many counterpart of {@link reindexByKey}, with the same contract.
 */
export function groupByKey<K, V>(
  keys: readonly K[],
  rows: readonly V[],
  keyOf: (row: V) => K | null | undefined
): V[][] {
  const map = new Map<K, V[]>();
  for (const row of rows) {
    const k = keyOf(row);
    if (k === null || k === undefined) {
      continue;
    }
    const list = map.get(k);
    if (list) {
      list.push(row);
    } else {
      map.set(k, [row]);
    }
  }
  return keys.map((k) => map.get(k) ?? []);
}

/** A filter made of plain column = value pairs on a model's own columns. */
export type PlainFilter = Record<string, string | number | boolean | null>;

/**
 * Whether `where` is a plain filter: no operators, lists or nesting, and no
 * "$association.column$" or "table.column" keys (those only work inside the
 * join of the per-row getter). Loaders batch only such filters; anything else
 * keeps the caller's own query.
 */
export function isPlainFilter(where: unknown): where is PlainFilter {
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

/** A stable key for a plain filter, independent of property order. */
export function plainFilterKey(where: PlainFilter): string {
  return JSON.stringify(
    Object.keys(where)
      .sort()
      .map((key) => [key, where[key]])
  );
}
