import { graphqlServerSettings } from "./graphql-server-settings";
import { DEFAULT_QUERY_MAX_COST, DEFAULT_QUERY_MAX_DEPTH } from "./query-limits/query-limits";

describe("graphqlServerSettings (BAD-470)", () => {
  it.each(["production", "staging"])("hides stack traces in %s", (env) => {
    expect(graphqlServerSettings({ env }).includeStacktraceInErrorResponses).toBe(false);
  });

  it.each(["development", "test", undefined])("shows stack traces in %s", (env) => {
    expect(graphqlServerSettings({ env }).includeStacktraceInErrorResponses).toBe(true);
  });

  it.each(["production", "staging"])(
    "hides the message of an unclassified error in %s (BAD-477)",
    (env) => {
      expect(graphqlServerSettings({ env }).hideInternalMessages).toBe(true);
    }
  );

  it.each(["development", "test", undefined])(
    "shows the message of an unclassified error in %s, for developers",
    (env) => {
      expect(graphqlServerSettings({ env }).hideInternalMessages).toBe(false);
    }
  );

  it("does not use the debug option, which Apollo Server 5 ignores", () => {
    expect(graphqlServerSettings({ env: "staging" })).not.toHaveProperty("debug");
  });

  it.each(["production", "staging", "development"])(
    "never sends request variables to usage reporting in %s",
    (env) => {
      expect(graphqlServerSettings({ env }).sendVariableValues).toEqual({ none: true });
    }
  );

  it("keeps introspection on when it is not configured, as the frontend build needs it", () => {
    expect(graphqlServerSettings({ env: "production" }).introspection).toBe(true);
  });

  it.each([
    [false, false],
    ["false", false],
    [true, true],
    ["true", true],
    ["", true],
  ])("follows GRAPHQL_INTROSPECTION=%p", (introspection, expected) => {
    expect(graphqlServerSettings({ env: "production", introspection }).introspection).toBe(
      expected
    );
  });

  describe("query limits (BAD-487)", () => {
    it("uses the defaults when GRAPHQL_MAX_DEPTH and GRAPHQL_MAX_COST are not set", () => {
      expect(graphqlServerSettings({ env: "production" }).queryLimits).toEqual({
        maxDepth: DEFAULT_QUERY_MAX_DEPTH,
        maxCost: DEFAULT_QUERY_MAX_COST,
      });
      expect(graphqlServerSettings({ maxDepth: "", maxCost: "" }).queryLimits).toEqual({
        maxDepth: DEFAULT_QUERY_MAX_DEPTH,
        maxCost: DEFAULT_QUERY_MAX_COST,
      });
    });

    it("takes the configured limits", () => {
      expect(graphqlServerSettings({ maxDepth: "15", maxCost: 2000 }).queryLimits).toEqual({
        maxDepth: 15,
        maxCost: 2000,
      });
    });
  });
});
