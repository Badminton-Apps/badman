import { resolve } from "node:path";
import { repositorySources, scanRepository } from "./scanner";

/**
 * Every GraphQL mutation, query and field resolver, and every REST handler,
 * declares who may call it with `@Authorize`, `@Public`, `@LoggedIn` or
 * `@Authenticated` (specs/041-s4-authorization-hygiene, FR-001/FR-002, and
 * FR-001a for reads, BAD-486). The guard refuses an operation without one;
 * runtime-metadata.spec.ts checks the same on what Nest registers.
 */
describe("authorization declarations", () => {
  const root = resolve(__dirname, "../../../..");
  const operations = scanRepository(root);

  it("finds the repository's operations", () => {
    const count = (kind: string) => operations.filter((o) => o.kind === kind).length;
    expect(count("mutation")).toBeGreaterThan(50);
    expect(count("rest")).toBeGreaterThan(10);
    expect(count("query")).toBeGreaterThan(60);
    expect(count("field")).toBeGreaterThan(100);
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
   * `@AllowAnonymous()` skips the token check for its own handler only. On a
   * GraphQL operation the field resolvers below it would still check the token,
   * so it is for REST routes only (contracts/authorization.md).
   */
  it("uses @AllowAnonymous only on REST routes", () => {
    const graphql = operations
      .filter((o) => o.allowAnonymous && o.kind !== "rest")
      .map((o) => o.key);

    expect(graphql).toEqual([]);
  });

  /**
   * Resolvers, controllers, services and policies declare permissions with
   * policies or check them with `holds()`, both of which only take catalog
   * constants (BAD-474). Only the authorization package calls
   * `hasAnyPermission` itself, plus the player field visibility in the database
   * package, which cannot depend on it and builds its strings from the
   * constants with `globalPermission`.
   */
  it("no code outside the authorization package checks a permission string itself", () => {
    const allowed = [
      /^packages\/backend-authorization\/src\//,
      /^packages\/backend-database\/src\/player-field-visibility\.ts$/,
    ];
    const direct = repositorySources(root)
      .filter(({ path }) => !allowed.some((pattern) => pattern.test(path)))
      .filter(({ source }) => /\.has(Any|All)Permissions?\(/.test(source))
      .map(({ path }) => path);

    expect(direct).toEqual([]);
  });
});
