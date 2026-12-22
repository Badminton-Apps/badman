import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Every read of a saved line-up, or of the players of a competition game, goes through the
 * line-up visibility rule in lineup-visibility.ts (BAD-485, BAD-470 T080). This test lists
 * the places that read them. A new read fails here until it is checked and added below.
 */
const SRC = join(__dirname, "../../..");

const READS =
  /getAssemblies\(|Assembly\.find\w*\(|\.assemblies\(|GamePlayerMembership\.find\w*\(|\.gamePlayers\(/;

/** file → why its reads are allowed. */
const KNOWN_READS: Record<string, string> = {
  "resolvers/event/competition/lineup-visibility.ts": "the rule itself",
  "resolvers/event/competition/encounter.resolver.ts":
    "assemblies and the line-up player check apply getLineupAccess",
  "resolvers/game/game.resolver.ts":
    "game players apply getGameLineupAccess; the update reads memberships to replace them",
  "resolvers/event/competition/assembly.resolver.ts":
    "saving a line-up: the caller's own team, after the save policy",
  "loaders/encounter-list-loader.service.ts":
    "batched loads; only the resolvers above return their rows",
};

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".spec.ts") ? [path] : [];
  });

describe("line-up read paths (BAD-470)", () => {
  const readers = sourceFiles(SRC)
    .filter((file) => READS.test(readFileSync(file, "utf8")))
    .map((file) => relative(SRC, file))
    .sort();

  it("only reads line-ups and game players where the visibility rule is applied", () => {
    expect(readers).toEqual(Object.keys(KNOWN_READS).sort());
  });

  it.each(
    Object.keys(KNOWN_READS).filter(
      (file) => !file.startsWith("loaders/") && !file.includes("assembly.resolver")
    )
  )("%s applies the visibility rule", (file) => {
    expect(readFileSync(join(SRC, file), "utf8")).toMatch(
      /getLineupAccess|getGameLineupAccess|resolveLineupAccess/
    );
  });
});
