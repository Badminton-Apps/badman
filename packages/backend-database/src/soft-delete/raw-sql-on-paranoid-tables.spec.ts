import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * Raw SQL skips Sequelize's paranoid filter, so a raw query on a soft-deletable table returns
 * deleted records unless it filters them itself (BAD-475, spec 041 T061). This test lists every
 * raw reference to those tables in the source of the apps and packages, counted per table, and
 * how many `"deletedAt" IS NULL` filters the file has. A new query, or a filter that is added or
 * removed, fails the test until the entry below is updated with how it treats deleted records.
 */
const REVIEWED: Record<string, { tables: Record<string, number>; filtered: number; why: string }> =
  {
    "packages/backend-search/src/services/search/search.service.ts": {
      tables: { Players: 1 },
      filtered: 1,
      why: "a search finds active players only, like the paranoid model",
    },
    "packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts": {
      tables: { EncounterCompetitions: 6, Games: 3, Teams: 2 },
      filtered: 0,
      why: "a player's own encounters: an encounter of a deleted team is still theirs; both queries only pick encounter ids that a paranoid EncounterCompetition read then loads, so encounters of a removed event drop out there (BAD-506)",
    },
    "packages/backend-graphql/src/resolvers/event/competition/subevent.resolver.ts": {
      tables: { DrawCompetitions: 1, EncounterCompetitions: 1, Games: 1, Players: 1 },
      filtered: 0,
      why: "the average level of the players who played in a sub-event: a deleted player played too; the draws, encounters and games of one sub-event are hidden together with it, and a hidden sub-event is not found (BAD-506)",
    },
    "apps/worker/sync/src/app/processors/sync-twizzit/sync-twizzit.ts": {
      tables: { Players: 1 },
      filtered: 0,
      why: "resets competitionPlayer on every row before the import sets it again; a deleted player's flag does not matter",
    },
  };

const TABLES = [
  "Clubs",
  "Players",
  "Teams",
  "Locations",
  "EventCompetitions",
  "EventTournaments",
  // Hidden together with a removed event (BAD-506).
  "SubEventCompetitions",
  "SubEventTournaments",
  "DrawCompetitions",
  "DrawTournaments",
  "EncounterCompetitions",
  "Games",
  "Entries",
];
// Case-insensitive, with an optional schema that may be quoted: FROM "Players", from
// public."Players", JOIN "event"."Locations". The table itself is always quoted in this code base.
const RAW_SQL = new RegExp(
  `\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(?:"?(?:public|event)"?\\.)?"(${TABLES.join("|")})"`,
  "gi"
);
const FILTER = /"deletedAt"\s+IS\s+NULL/gi;

const root = join(__dirname, "../../../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (["node_modules", "dist", "_testing", "__tests__", "coverage"].includes(name)) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".spec.ts") ? [path] : [];
  });
}

function canonical(table: string): string {
  return TABLES.find((t) => t.toLowerCase() === table.toLowerCase()) ?? table;
}

describe("raw SQL on soft-deletable tables (BAD-475)", () => {
  const found = new Map<string, { tables: Record<string, number>; filtered: number }>();
  for (const base of ["apps", "packages"]) {
    for (const file of sourceFiles(join(root, base))) {
      const source = readFileSync(file, "utf8");
      const matches = [...source.matchAll(RAW_SQL)];
      if (matches.length === 0) continue;
      const tables: Record<string, number> = {};
      for (const match of matches) {
        const table = canonical(match[1]);
        tables[table] = (tables[table] ?? 0) + 1;
      }
      found.set(relative(root, file), {
        tables,
        filtered: (source.match(FILTER) ?? []).length,
      });
    }
  }

  it("finds only reviewed raw queries, each with the reviewed number of filters", () => {
    const expected = Object.fromEntries(
      Object.entries(REVIEWED).map(([file, { tables, filtered }]) => [file, { tables, filtered }])
    );
    expect(Object.fromEntries(found)).toEqual(expected);
  });

  it.each([
    ['FROM public."Players"', "Players"],
    ['from "public"."Players"', "Players"],
    ['JOIN "event"."Locations" l', "Locations"],
    ['update "teams" set', "Teams"],
  ])("recognises %s", (sql, table) => {
    const [match] = [...sql.matchAll(RAW_SQL)];
    expect(canonical(match[1])).toBe(table);
  });

  it("counts every filter in a file", () => {
    expect(`a."deletedAt" IS NULL and b."deletedAt"  is null`.match(FILTER)).toHaveLength(2);
  });
});
