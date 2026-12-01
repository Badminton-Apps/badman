import { ListArgs } from "./list.args";

describe("ListArgs.isEmpty (BAD-415)", () => {
  it.each([
    ["no arguments", undefined],
    ["an empty object", {}],
    ["the GraphQL defaults", { skip: 0, take: null }],
    ["an empty order", { order: [] }],
  ])("is true for %s", (_label, args) => {
    expect(ListArgs.isEmpty(args as ListArgs)).toBe(true);
  });

  it.each([
    ["a filter, even an empty one", { where: {} }],
    ["an offset", { skip: 5 }],
    ["a limit, even zero", { take: 0 }],
    ["an order", { order: [{ field: "date", direction: "ASC" }] }],
  ])("is false for %s", (_label, args) => {
    expect(ListArgs.isEmpty(args as ListArgs)).toBe(false);
  });
});
