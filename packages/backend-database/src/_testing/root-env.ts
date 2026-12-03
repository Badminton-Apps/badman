import { existsSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { parseEnv } from "util";

/**
 * Copies the repo root `.env` into `env`, without overriding set variables.
 * (Not `process.loadEnvFile`: Jest gives each test file its own copy of
 * `process.env`, which that would not update.)
 */
export function loadRootEnv(env: NodeJS.ProcessEnv): void {
  let dir = __dirname;
  while (!existsSync(join(dir, "pnpm-workspace.yaml"))) {
    const parent = dirname(dir);
    if (parent === dir) {
      return;
    }
    dir = parent;
  }
  const envFile = join(dir, ".env");
  if (!existsSync(envFile)) {
    return;
  }
  for (const [key, value] of Object.entries(parseEnv(readFileSync(envFile, "utf8")))) {
    env[key] ??= value;
  }
}
