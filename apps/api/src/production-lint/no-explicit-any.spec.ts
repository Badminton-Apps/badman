import { ESLint, Linter } from "eslint";
import { resolve } from "node:path";

/**
 * Production code has no `any` (specs/041-s4-authorization-hygiene, FR-039,
 * BAD-477). The repository's lint config refuses it, and refuses every comment
 * that could switch the check off; each package's own lint run applies that to
 * its files. These tests prove the config does so, on sample files.
 */
describe("no `any` in production code", () => {
  const root = resolve(__dirname, "../../../..");
  const production = "packages/backend-graphql/src/example.ts";

  // The repository's own config, loaded here: ESLint would load it with a dynamic import,
  // which Jest does not run.
  const config = require(resolve(root, "eslint.config.js")) as Linter.Config[];

  async function errors(source: string, filePath = production) {
    const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: config });
    const [result] = await eslint.lintText(source, { filePath: resolve(root, filePath) });
    return result.messages.filter((m) => m.severity === 2).map((m) => m.ruleId);
  }

  const usesAny = "export const value: any = 1;\n";

  it("refuses `any` in a production file", async () => {
    expect(await errors(usesAny)).toContain("@typescript-eslint/no-explicit-any");
  });

  it("refuses `any` in a declaration file", async () => {
    expect(await errors(usesAny, "packages/backend-graphql/src/example.d.ts")).toContain(
      "@typescript-eslint/no-explicit-any"
    );
  });

  it("allows `any` in a test", async () => {
    expect(await errors(usesAny, "packages/backend-graphql/src/example.spec.ts")).toEqual([]);
  });

  it.each([
    [
      "a disable for the rule",
      `// eslint-disable-next-line @typescript-eslint/no-explicit-any\n${usesAny}`,
    ],
    [
      "a same-line disable",
      "export const value: any = 1; // eslint-disable-line @typescript-eslint/no-explicit-any\n",
    ],
    ["a disable without rules", `// eslint-disable-next-line\n${usesAny}`],
    ["a file-wide disable", `/* eslint-disable */\n${usesAny}`],
    [
      "a multi-line disable",
      `/* eslint-disable\n  @typescript-eslint/no-explicit-any */\n${usesAny}`,
    ],
    ["an inline config", `/* eslint @typescript-eslint/no-explicit-any: "off" */\n${usesAny}`],
  ])("refuses %s", async (_name, source) => {
    expect(await errors(source)).not.toEqual([]);
  });

  it("allows a disable of another rule for the next line", async () => {
    const source =
      "// eslint-disable-next-line @typescript-eslint/no-unused-vars\nconst unused = 1;\nexport {};\n";

    expect(await errors(source)).toEqual([]);
  });
});
