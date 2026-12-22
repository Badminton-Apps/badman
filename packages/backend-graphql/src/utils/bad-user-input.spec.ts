import { badUserInput } from "./bad-user-input";

describe("badUserInput", () => {
  it("carries BAD_USER_INPUT and the field", () => {
    expect(badUserInput("Give a name", "name")).toMatchObject({
      message: "Give a name",
      extensions: { code: "BAD_USER_INPUT", field: "name" },
    });
  });

  it("leaves the field out when there is none", () => {
    expect(badUserInput("Invalid arguments").extensions).toEqual({ code: "BAD_USER_INPUT" });
  });
});
