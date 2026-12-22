import { resolve } from "node:path";
import { repositorySources, scanRepository } from "./scanner";

/**
 * Every GraphQL mutation and REST handler declares who may call it with
 * `@Authorize`, `@Public`, `@LoggedIn` or `@Authenticated` (specs/041-s4-authorization-hygiene,
 * FR-001/FR-002). The guard refuses a mutation or REST handler without one;
 * runtime-metadata.spec.ts checks the same on what Nest registers.
 */
describe("authorization declarations", () => {
  const root = resolve(__dirname, "../../../..");
  const operations = scanRepository(root);

  it("finds the repository's operations", () => {
    expect(operations.filter((o) => o.kind === "mutation").length).toBeGreaterThan(50);
    expect(operations.filter((o) => o.kind === "rest").length).toBeGreaterThan(10);
  });

  it("every operation has an authorization marker", () => {
    expect(operations.filter((o) => !o.marked).map((o) => o.key)).toEqual([]);
  });

  it("never combines @AllowAnonymous with a marker that needs a login", () => {
    const conflicting = operations
      .filter((o) => o.allowAnonymous && o.marker !== undefined && o.marker !== "Public")
      .map((o) => o.key);

    expect(conflicting).toEqual([]);
  });

  /**
   * Resolvers and controllers declare permissions with policies or check them
   * with `holds()`, both of which only take catalog constants (BAD-474).
   */
  it("no resolver or controller checks a permission string itself", () => {
    const direct = repositorySources(root)
      .filter(({ source }) => /@(Resolver|Controller)\(/.test(source))
      .filter(({ source }) => /\.has(Any|All)Permissions?\(/.test(source))
      .map(({ path }) => path);

    expect(direct).toEqual([]);
  });
});
