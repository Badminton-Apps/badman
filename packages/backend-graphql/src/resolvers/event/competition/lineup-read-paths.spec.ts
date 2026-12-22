import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Every read of a saved line-up, or of the players of a competition game, goes through the
 * line-up visibility rule in lineup-visibility.ts (BAD-485, BAD-470 T080). This test counts
 * those reads per file. A new read, also in a file listed here, fails until it is checked and
 * the count below is raised with the reason.
 */
const PACKAGES = join(__dirname, "../../../../..");
const SCANNED = ["backend-graphql/src", "backend-competition/assembly/src"];

const READS =
  /getAssemblies\(|Assembly\.find\w*\(|\.assemblies\(|GamePlayerMembership\.find\w*\(|\.gamePlayers\(|getGames\(|as: "players"/g;

/** file → number of reads, and why they are allowed. */
const KNOWN_READS: Record<string, { count: number; why: string }> = {
  "backend-graphql/src/resolvers/event/competition/lineup-visibility.ts": {
    count: 1,
    why: "the rule itself",
  },
  "backend-graphql/src/resolvers/event/competition/encounter.resolver.ts": {
    count: 6,
    why: "assemblies and isPlayerPlayed apply getLineupAccess; the games join only filters",
  },
  "backend-graphql/src/resolvers/game/game.resolver.ts": {
    count: 3,
    why: "games and game players apply getGameLineupAccess; the update replaces memberships",
  },
  "backend-graphql/src/resolvers/event/competition/assembly.resolver.ts": {
    count: 2,
    why: "saving a line-up: the caller's own team, after the save policy",
  },
  "backend-graphql/src/resolvers/player/player.resolver.ts": {
    count: 2,
    why: "Player.games applies getGameLineupAccess; ranking recalculation is a write",
  },
  "backend-graphql/src/loaders/encounter-list-loader.service.ts": {
    count: 3,
    why: "batched loads; only the resolvers above return their rows",
  },
  "backend-graphql/src/resolvers/event/competition/event.resolver.ts": {
    count: 1,
    why: "removing an event",
  },
  "backend-graphql/src/resolvers/event/tournament/event.resolver.ts": {
    count: 1,
    why: "tournament games, no line-ups",
  },
  "backend-graphql/src/resolvers/event/tournament/draw.resolver.ts": {
    count: 2,
    why: "tournament games, no line-ups",
  },
  "backend-graphql/src/resolvers/event/enrollment-validation-cache.service.ts": {
    count: 1,
    why: "team players, not a line-up",
  },
  "backend-graphql/src/resolvers/team/team-association.service.ts": {
    count: 1,
    why: "team players, not a line-up",
  },
  "backend-graphql/src/resolvers/team/team.resolver.ts": {
    count: 1,
    why: "team players, not a line-up",
  },
  "backend-competition/assembly/src/services/validate/assembly.service.ts": {
    count: 3,
    why: "the team's own line-up; the club's other line-ups that day only for the own side (BAD-454); the opponent's only when the caller may see it",
  },
};

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".spec.ts") ? [path] : [];
  });

const readsPerFile = (): Record<string, number> =>
  Object.fromEntries(
    SCANNED.flatMap((dir) => sourceFiles(join(PACKAGES, dir)))
      .map((file): [string, number] => [
        relative(PACKAGES, file),
        readFileSync(file, "utf8").match(READS)?.length ?? 0,
      ])
      .filter(([, count]) => count > 0)
  );

describe("line-up read paths (BAD-470)", () => {
  it("only reads line-ups and game players in the places checked below", () => {
    const expected = Object.fromEntries(
      Object.entries(KNOWN_READS).map(([file, { count }]) => [file, count])
    );
    expect(readsPerFile()).toEqual(expected);
  });

  it.each([
    "backend-graphql/src/resolvers/event/competition/encounter.resolver.ts",
    "backend-graphql/src/resolvers/game/game.resolver.ts",
    "backend-graphql/src/resolvers/player/player.resolver.ts",
    "backend-graphql/src/resolvers/event/competition/assembly.resolver.ts",
  ])("%s applies the visibility rule", (file) => {
    expect(readFileSync(join(PACKAGES, file), "utf8")).toMatch(
      /getLineupAccess|getGameLineupAccess/
    );
  });

  it("only compares with the opponent's line-up when the caller may see it", () => {
    const service = readFileSync(
      join(PACKAGES, SCANNED[1], "services/validate/assembly.service.ts"),
      "utf8"
    );
    expect(service).toMatch(/args\.readOtherLineUps && args\.readOpponentLineUp && encounter/);
    expect(
      readFileSync(
        join(PACKAGES, "backend-graphql/src/resolvers/event/competition/assembly.resolver.ts"),
        "utf8"
      )
    ).toMatch(/readOpponentLineUp: \(await getLineupAccess\(user, encounter\)\)\[opponent\]/);
  });
});
