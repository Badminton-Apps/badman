import { integerSetting, isDeployedEnvironment } from "./settings";

describe("integerSetting", () => {
  it.each([
    [12, 12],
    ["12", 12],
    [" 7 ", 7],
  ])("reads %p as %p", (value, expected) => {
    expect(integerSetting(value)).toBe(expected);
  });

  it.each([undefined, null, "", "  ", "abc", "1.5", 0, -1])("ignores %p", (value) => {
    expect(integerSetting(value)).toBeUndefined();
  });

  it("accepts zero when the minimum is zero", () => {
    expect(integerSetting("0", 0)).toBe(0);
    expect(integerSetting(-1, 0)).toBeUndefined();
  });
});

describe("isDeployedEnvironment", () => {
  it.each([
    ["production", true],
    ["staging", true],
    ["development", false],
    ["test", false],
    [undefined, false],
  ])("%p is deployed: %p", (env, expected) => {
    expect(isDeployedEnvironment(env)).toBe(expected);
  });
});
