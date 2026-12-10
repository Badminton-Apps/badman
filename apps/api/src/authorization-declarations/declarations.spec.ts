import { resolve } from "node:path";
import { UNMARKED_ALLOW_LIST } from "./allow-list";
import { scanRepository } from "./scanner";

/**
 * Every GraphQL mutation and REST handler declares who may call it with
 * `@Authorize`, `@Public`, `@LoggedIn` or `@Authenticated` (specs/041-s4-authorization-hygiene,
 * FR-001/FR-002). Operations from before BAD-467 are on the allow-list until
 * they are converted.
 */
describe("authorization declarations", () => {
  const root = resolve(__dirname, "../../../..");
  const operations = scanRepository(root);
  const allowed = new Set(UNMARKED_ALLOW_LIST);

  it("finds the repository's operations", () => {
    expect(operations.filter((o) => o.kind === "mutation").length).toBeGreaterThan(50);
    expect(operations.filter((o) => o.kind === "rest").length).toBeGreaterThan(10);
  });

  it("every operation has an authorization marker", () => {
    const missing = operations.filter((o) => !o.marked && !allowed.has(o.key)).map((o) => o.key);

    expect(missing).toEqual([]);
  });

  it("the allow-list only holds operations that still exist without a marker", () => {
    const unmarked = new Set(operations.filter((o) => !o.marked).map((o) => o.key));
    const stale = UNMARKED_ALLOW_LIST.filter((key) => !unmarked.has(key));

    expect(stale).toEqual([]);
  });

  it("never combines @AllowAnonymous with a marker that needs a login", () => {
    // @AllowAnonymous skips token validation, so the caller is always anonymous.
    const conflicting = operations
      .filter((o) => o.allowAnonymous && o.marker !== undefined && o.marker !== "Public")
      .map((o) => o.key);

    expect(conflicting).toEqual([]);
  });

  it("the allow-list is sorted and has no duplicates", () => {
    expect([...UNMARKED_ALLOW_LIST]).toEqual([...new Set(UNMARKED_ALLOW_LIST)].sort());
  });
});
