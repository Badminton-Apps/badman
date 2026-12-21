import { GraphQLError } from "graphql";
import { Op } from "sequelize";
import { ErrorCode } from "./error-codes";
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

const listArgs = (args: Partial<ListArgs>) => Object.assign(new ListArgs(), args);

const refusal = (args: Partial<ListArgs>): GraphQLError => {
  try {
    ListArgs.toFindOptions(listArgs(args));
  } catch (error) {
    return error as GraphQLError;
  }
  throw new Error("expected the list arguments to be refused");
};

describe("ListArgs.toFindOptions", () => {
  it("passes a filter and a sort order on open columns through", () => {
    const options = ListArgs.toFindOptions(
      listArgs({
        take: 10,
        where: { $or: [{ firstName: { $iLike: "%jan%" } }, { memberId: "123" }] },
        order: [{ field: "lastName", direction: "ASC" }],
      })
    );

    expect(options).toMatchObject({
      limit: 10,
      where: { [Op.or]: [{ firstName: { [Op.iLike]: "%jan%" } }, { memberId: "123" }] },
      order: [["lastName", "ASC"]],
    });
  });

  it.each([
    ["a direct filter", { email: "jan@example.com" }, "email"],
    ["a range", { birthDate: { $gte: "2010-01-01" } }, "birthDate"],
    ["a filter inside $or", { $or: [{ firstName: "Jan" }, { phone: "0470" }] }, "phone"],
    ["a filter inside $and and $not", { $and: [{ $not: { sub: null } }] }, "sub"],
    ["a joined column", { "$Player.email$": "jan@example.com" }, "email"],
    ["a column comparison", { firstName: { $eq: { $col: "Player.birthDate" } } }, "birthDate"],
  ])("refuses %s on a protected column", (_what, where, field) => {
    const error = refusal({ where });

    expect(error).toBeInstanceOf(GraphQLError);
    expect(error.extensions).toEqual({ code: ErrorCode.BAD_USER_INPUT, field });
  });

  it.each(["email", "phone", "birthDate", "sub", "Player.birthDate"])(
    "refuses a sort order on %s",
    (field) => {
      const error = refusal({ order: [{ field, direction: "ASC" }] });

      expect(error.extensions?.["code"]).toBe(ErrorCode.BAD_USER_INPUT);
    }
  );

  it.each([
    ["a location's phone number", { name: "Location" }, { phone: "03" }],
    ["a column no model protects", { name: "Team" }, { birthDate: "2010-01-01" }],
  ])("allows a filter on %s when the list names its model", (_what, model, where) => {
    expect(() => ListArgs.toFindOptions(listArgs({ where }), model)).not.toThrow();
  });

  it.each([
    ["its own protected column", { name: "Team" }, { email: "captain@example.com" }, "email"],
    ["a joined player column", { name: "Location" }, { "$Player.phone$": "0470" }, "phone"],
    ["a column under an unknown alias", { name: "Location" }, { "$players.email$": "x" }, "email"],
  ])("still refuses %s when the list names its model", (_what, model, where, field) => {
    expect(() => ListArgs.toFindOptions(listArgs({ where }), model)).toThrow(
      expect.objectContaining({ extensions: { code: ErrorCode.BAD_USER_INPUT, field } })
    );
  });

  it("does not mistake a value for a column", () => {
    expect(() =>
      ListArgs.toFindOptions(listArgs({ where: { firstName: "email", lastName: ["phone"] } }))
    ).not.toThrow();
  });
});
