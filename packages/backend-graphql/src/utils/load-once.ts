/**
 * Loads an entity once per request into the policy context's `loaded` cache,
 * so a second policy or the resolver can reuse it. A missing entity is cached
 * as `null`.
 */
export async function loadOnce<T>(
  loaded: Map<string, unknown>,
  key: string,
  load: () => Promise<T | null>
): Promise<T | null> {
  if (!loaded.has(key)) {
    loaded.set(key, await load());
  }
  return loaded.get(key) as T | null;
}
