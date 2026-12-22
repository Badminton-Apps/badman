import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * Raw SQL skips Sequelize's paranoid filter, so a raw query on a soft-deletable table returns
 * deleted records unless it filters them itself (BAD-475, spec 041 T061). This test lists every
 * raw query on those tables in the source of the apps and packages. A new one fails the test
 * until it is added below, with how it treats deleted records.
 */
const REVIEWED: Record<string, { tables: string[]; handling: "filters" | string }> = {
  "packages/backend-search/src/services/search/search.service.ts": {
    tables: ["Players"],
    handling: "filters",
  },
  "packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts": {
    tables: ["Teams"],
    handling: "filters",
  },
  "packages/backend-graphql/src/resolvers/event/competition/subevent.resolver.ts": {
    tables: ["Players"],
    handling: "filters",
  },
  "apps/worker/sync/src/app/processors/sync-twizzit/sync-twizzit.ts": {
    tables: ["Players"],
    // Resets a flag on every player before the import sets it again; a deleted player's flag
    // does not matter.
    handling: "resets competitionPlayer on all rows, deleted ones included on purpose",
  },
};

const TABLES = ["Clubs", "Players", "Teams", "Locations", "EventCompetitions", "EventTournaments"];
const RAW_SQL = new RegExp(
  `\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(?:(?:public|event)\\.)?"(${TABLES.join("|")})"`,
  "g"
);

const root = join(__dirname, "../../../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (["node_modules", "dist", "_testing", "__tests__", "coverage"].includes(name)) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".spec.ts") ? [path] : [];
  });
}

describe("raw SQL on soft-deletable tables (BAD-475)", () => {
  const found = new Map<string, Set<string>>();
  for (const base of ["apps", "packages"]) {
    for (const file of sourceFiles(join(root, base))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(RAW_SQL)) {
        const key = relative(root, file);
        found.set(key, (found.get(key) ?? new Set()).add(match[1]));
      }
    }
  }

  it("finds only reviewed raw queries", () => {
    const actual = Object.fromEntries(
      [...found].map(([file, tables]) => [file, [...tables].sort()])
    );
    const expected = Object.fromEntries(
      Object.entries(REVIEWED).map(([file, { tables }]) => [file, [...tables].sort()])
    );
    expect(actual).toEqual(expected);
  });

  it.each(Object.entries(REVIEWED).filter(([, r]) => r.handling === "filters"))(
    "%s leaves deleted records out",
    (file) => {
      expect(readFileSync(join(root, file), "utf8")).toMatch(/"deletedAt" IS NULL/);
    }
  );
});
