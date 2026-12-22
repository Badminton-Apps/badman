import { graphqlServerSettings } from "./graphql-server-settings";

describe("graphqlServerSettings (BAD-470)", () => {
  it.each(["production", "staging"])("hides stack traces in %s", (env) => {
    expect(graphqlServerSettings({ env }).includeStacktraceInErrorResponses).toBe(false);
  });

  it.each(["development", "test", undefined])("shows stack traces in %s", (env) => {
    expect(graphqlServerSettings({ env }).includeStacktraceInErrorResponses).toBe(true);
  });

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
});
