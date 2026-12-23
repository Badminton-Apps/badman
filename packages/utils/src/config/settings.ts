/** Environments that serve real users. `NODE_ENV` accepts no others (configuration.ts). */
export const DEPLOYED_ENVIRONMENTS: readonly string[] = ["production", "staging"];

export const isDeployedEnvironment = (env: string | undefined | null): boolean =>
  DEPLOYED_ENVIRONMENTS.includes(env ?? "");

/**
 * A whole-number setting at or above `min`, from config or `process.env`; anything
 * else (unset, blank, not a number) is `undefined`, so the caller's default applies.
 */
export function integerSetting(
  value: number | string | undefined | null,
  min = 1
): number | undefined {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed >= min
    ? parsed
    : undefined;
}
