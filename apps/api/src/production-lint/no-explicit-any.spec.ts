import { ESLint, Linter } from "eslint";
import { resolve } from "node:path";
import { repositorySources } from "../authorization-declarations/scanner";

/**
 * Production code has no `any` (specs/041-s4-authorization-hygiene, FR-039,
 * BAD-477): lint refuses it, and no comment may switch that check off. It runs
 * in the API, which depends on every package, so it reruns when any of them
 * changes, like the authorization declaration test.
 */
describe("no `any` in production code", () => {
  const root = resolve(__dirname, "../../../..");
  const isProduction = (path: string) =>
    /\/src\//.test(path) && !/\/(_testing|__tests__|__integration__)\//.test(path);

  // The repository's own config, loaded here: ESLint would load it with a dynamic import,
  // which Jest does not run.
  const config = require(resolve(root, "eslint.config.js")) as Linter.Config[];

  async function anyErrors(filePath: string) {
    const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: config });
    const [result] = await eslint.lintText("export const value: any = 1;\n", {
      filePath: resolve(root, filePath),
    });
    return result.messages.filter(
      (m) => m.ruleId === "@typescript-eslint/no-explicit-any" && m.severity === 2
    );
  }

  it("lint refuses `any` in a production file", async () => {
    expect(await anyErrors("packages/backend-graphql/src/example.ts")).toHaveLength(1);
  });

  it("lint allows `any` in a test", async () => {
    expect(await anyErrors("packages/backend-graphql/src/example.spec.ts")).toHaveLength(0);
  });

  it("no production file switches the check off", () => {
    const disabled = repositorySources(root)
      .filter(({ path }) => isProduction(path))
      .filter(({ source }) => /eslint-disable[^\n]*no-explicit-any/.test(source))
      .map(({ path }) => path);

    expect(disabled).toEqual([]);
  });
});
