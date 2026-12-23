import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";

/**
 * The models of an event's tree are paranoid, and a before-destroy hook keeps their destroy()
 * a hard delete (BAD-506, hard-destroy.ts). A destroy with `hooks: false` skips that hook and
 * would only hide the rows, so it must pass `force: true` itself. This test finds every
 * `<Model>.destroy({ ... hooks: false ... })` on those models in the apps and packages, tests
 * included, and fails when one has no `force: true`.
 */
const TREE_MODELS = [
  "SubEventCompetition",
  "SubEventTournament",
  "DrawCompetition",
  "DrawTournament",
  "EncounterCompetition",
  "Game",
  "EventEntry",
];
const DESTROY = new RegExp(`\\b(${TREE_MODELS.join("|")})\\.destroy\\(`, "g");

const root = join(__dirname, "../../../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (["node_modules", "dist", "coverage"].includes(name)) return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    // This file holds examples of what it looks for.
    return name.endsWith(".ts") && path !== __filename ? [path] : [];
  });
}

/** The arguments of the call that starts at `open` (the opening parenthesis). */
function callArguments(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "(") depth++;
    if (source[i] === ")" && --depth === 0) return source.slice(open + 1, i);
  }
  return source.slice(open + 1);
}

/** The tree-model destroys without hooks and without force, as `file: Model.destroy(...)`. */
function softDestroysWithoutHooks(file: string, source: string): string[] {
  return [...source.matchAll(DESTROY)].flatMap((match) => {
    const args = callArguments(source, (match.index ?? 0) + match[0].length - 1);
    const withoutHooks = /\bhooks\s*:\s*false\b/.test(args);
    const forced = /\bforce\s*:\s*true\b/.test(args);
    return withoutHooks && !forced ? [`${file}: ${match[1]}.destroy(${args.trim()})`] : [];
  });
}

describe("destroy without hooks on the models of an event's tree (BAD-506)", () => {
  it("always passes force: true", () => {
    const found = ["apps", "packages"].flatMap((base) =>
      sourceFiles(join(root, base)).flatMap((file) =>
        softDestroysWithoutHooks(relative(root, file), readFileSync(file, "utf8"))
      )
    );
    expect(found).toEqual([]);
  });

  it.each([
    ["Game.destroy({ where: { linkId }, hooks: false })", 1],
    ["Game.destroy({ where: { linkId }, hooks: false, force: true })", 0],
    ["EncounterCompetition.destroy({\n  where: { id: ids },\n  hooks: false,\n})", 1],
    ["EventEntry.destroy({ where: { id }, transaction })", 0],
    ["Team.destroy({ where: { id }, hooks: false })", 0],
    ["Game.destroy({ where: { id: fn(a, b) }, hooks: false })", 1],
  ])("recognises %s", (source, count) => {
    expect(softDestroysWithoutHooks("x.ts", source)).toHaveLength(count);
  });
});
