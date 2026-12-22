import {
  buildSchema,
  getIntrospectionQuery,
  GraphQLError,
  OperationDefinitionNode,
  parse,
} from "graphql";
import { ErrorCode } from "../utils/error-codes";
import {
  assertWithinQueryLimits,
  DEFAULT_LIST_SIZE,
  DEFAULT_QUERY_MAX_COST,
  DEFAULT_QUERY_MAX_DEPTH,
  INTROSPECTION_MAX_DEPTH,
  operationCost,
  operationDepth,
  operationDepths,
  QueryLimits,
} from "./query-limits";
import { DEFAULT_LIST_MAX_TAKE } from "../utils/list.args";

const schema = buildSchema(`
  type Query {
    club(id: ID!): Club
    clubs(take: Int, skip: Int): PagedClub!
    players(take: Int): [Player!]!
  }
  type Mutation {
    renameClub(id: ID!, name: String!): Club
  }
  type PagedClub {
    count: Int!
    rows: [Club!]!
  }
  type Club {
    id: ID!
    name: String
    tags: [String!]
    teams(take: Int): [Team!]
    players: [Player!]
  }
  type Team {
    id: ID!
    name: String
    club: Club
    players: [Player!]
  }
  type Player {
    id: ID!
    fullName: String
    club: Club
  }
`);

const operationOf = (query: string, operationName?: string) => {
  const document = parse(query);
  const operation = document.definitions.find(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === "OperationDefinition" &&
      (operationName === undefined || definition.name?.value === operationName)
  );
  if (!operation) throw new Error("no operation");
  return { document, operation };
};

const depthOf = (query: string, operationName?: string) => {
  const { document, operation } = operationOf(query, operationName);
  return operationDepth(document, operation);
};

const costOf = (query: string, variables: Record<string, unknown> = {}, operationName?: string) => {
  const { document } = operationOf(query, operationName);
  return operationCost({ schema, document, operationName, variables });
};

const limits: QueryLimits = { maxDepth: 4, maxCost: 100 };

const check = (
  query: string,
  variables: Record<string, unknown> = {},
  within: QueryLimits = limits
) => {
  const { document, operation } = operationOf(query);
  return () => assertWithinQueryLimits({ schema, document, operation, variables, limits: within });
};

const defaults: QueryLimits = {
  maxDepth: DEFAULT_QUERY_MAX_DEPTH,
  maxCost: DEFAULT_QUERY_MAX_COST,
};

/** `__schema { types { fields { type { fields ... } } } }`, `levels` fields deep. */
const nestedIntrospection = (levels: number) => {
  const path = ["__schema", "types"];
  while (path.length < levels - 1) path.push(path.length % 2 === 0 ? "fields" : "type");
  return `{ ${path.join(" { ")} { name ${" }".repeat(path.length)} }`;
};

const refusal = (run: () => void): GraphQLError => {
  try {
    run();
  } catch (error) {
    return error as GraphQLError;
  }
  throw new Error("expected a refusal");
};

describe("query limits (BAD-487)", () => {
  describe("operationDepth", () => {
    it("counts every field level, leaves included", () => {
      expect(depthOf(`{ club(id: "1") { id } }`)).toBe(2);
      expect(depthOf(`{ club(id: "1") { teams { players { club { id } } } } }`)).toBe(5);
    });

    it("takes the deepest branch", () => {
      expect(depthOf(`{ club(id: "1") { id teams { id } } players { id } }`)).toBe(3);
    });

    it("follows fragments and inline fragments", () => {
      const query = `
        query Q { club(id: "1") { ...ClubParts } }
        fragment ClubParts on Club { teams { ... on Team { players { id } } } }
      `;
      expect(depthOf(query, "Q")).toBe(4);
    });

    it("measures only the operation that runs", () => {
      const query = `
        query Small { club(id: "1") { id } }
        query Deep { club(id: "1") { teams { players { club { id } } } } }
      `;
      expect(depthOf(query, "Small")).toBe(2);
    });

    it("does not count __typename", () => {
      expect(depthOf(`{ __typename club(id: "1") { __typename id } }`)).toBe(2);
    });

    it("measures __schema and __type apart from the rest of the operation", () => {
      const { document, operation } = operationOf(
        `{ club(id: "1") { id } __type(name: "Club") { fields { type { name } } } }`
      );
      expect(operationDepths(document, operation)).toEqual({ depth: 2, introspectionDepth: 4 });
    });

    it("leaves room above the introspection query type generation sends", () => {
      // The options graphql-codegen's URL loader passes.
      const query = getIntrospectionQuery({
        descriptions: true,
        specifiedByUrl: true,
        directiveIsRepeatable: true,
        schemaDescription: true,
        inputValueDeprecation: true,
        oneOf: true,
      });
      const { document, operation } = operationOf(query);
      const { introspectionDepth } = operationDepths(document, operation);
      expect(introspectionDepth).toBeLessThanOrEqual(INTROSPECTION_MAX_DEPTH - 5);
      expect(check(query, {}, defaults)).not.toThrow();
    });

    it("keeps the standard introspection query within the introspection depth limit", () => {
      const { document, operation } = operationOf(getIntrospectionQuery());
      const { depth, introspectionDepth } = operationDepths(document, operation);
      expect(depth).toBe(0);
      expect(introspectionDepth).toBeGreaterThan(DEFAULT_QUERY_MAX_DEPTH);
      expect(introspectionDepth).toBeLessThanOrEqual(INTROSPECTION_MAX_DEPTH);
    });
  });

  describe("operationCost", () => {
    it("costs one per object and nothing per scalar", () => {
      expect(costOf(`{ club(id: "1") { id name tags } }`)).toBe(1);
      expect(costOf(`{ club(id: "1") { id teams(take: 2) { id club { id } } } }`)).toBe(1 + 2 * 2);
    });

    it("multiplies a list by its page size", () => {
      expect(costOf(`{ players(take: 50) { id } }`)).toBe(50);
      expect(costOf(`{ players(take: 50) { club { id } } }`)).toBe(50 * 2);
    });

    it("counts a root list without a page size at the largest page, as it returns every row", () => {
      expect(costOf(`{ players { id } }`)).toBe(DEFAULT_LIST_MAX_TAKE);
    });

    it("counts a nested list without a page size at the default size", () => {
      expect(costOf(`{ club(id: "1") { players { id } } }`)).toBe(1 + DEFAULT_LIST_SIZE);
    });

    it("reads the page size from the variables", () => {
      expect(costOf(`query Q($take: Int) { players(take: $take) { id } }`, { take: 30 })).toBe(30);
    });

    it("applies the page size of a paged list to its rows", () => {
      expect(costOf(`{ clubs(take: 100) { count rows { id } } }`)).toBe(1 + 100);
      expect(costOf(`{ clubs { count rows { id } } }`)).toBe(1 + DEFAULT_LIST_MAX_TAKE);
    });

    it("adds up aliases of the same field", () => {
      expect(costOf(`{ a: players(take: 10) { id } b: players(take: 10) { id } }`)).toBe(20);
    });

    it("costs mutations the same way", () => {
      expect(costOf(`mutation { renameClub(id: "1", name: "x") { teams(take: 3) { id } } }`)).toBe(
        1 + 3
      );
    });

    it("counts introspection like other fields, except __typename", () => {
      expect(costOf(`{ __typename }`)).toBe(0);
      expect(costOf(`{ __schema { types { name } } }`)).toBe(1 + DEFAULT_LIST_SIZE);
    });
  });

  describe("assertWithinQueryLimits", () => {
    it("lets an operation within both limits through", () => {
      expect(check(`{ club(id: "1") { teams(take: 5) { players { id } } } }`)).not.toThrow();
    });

    it("refuses an operation deeper than the limit with QUERY_TOO_COMPLEX", () => {
      const error = refusal(check(`{ club(id: "1") { teams { players { club { id } } } } }`));
      expect(error).toBeInstanceOf(GraphQLError);
      expect(error.extensions).toEqual(
        expect.objectContaining({
          code: ErrorCode.QUERY_TOO_COMPLEX,
          limit: "depth",
          max: 4,
          actual: 5,
          http: { status: 400 },
        })
      );
    });

    it("refuses an operation that costs more than the limit with QUERY_TOO_COMPLEX", () => {
      const error = refusal(
        check(`query Q($take: Int) { players(take: $take) { club { id } } }`, { take: 60 })
      );
      expect(error.extensions).toEqual(
        expect.objectContaining({
          code: ErrorCode.QUERY_TOO_COMPLEX,
          limit: "cost",
          max: 100,
          actual: 120,
        })
      );
    });

    it("lets the standard introspection query through with the default limits", () => {
      expect(check(getIntrospectionQuery(), {}, defaults)).not.toThrow();
    });

    it("refuses introspection nested deeper than its own limit", () => {
      const depthOnly = { ...defaults, maxCost: Number.MAX_SAFE_INTEGER };
      expect(check(nestedIntrospection(INTROSPECTION_MAX_DEPTH), {}, depthOnly)).not.toThrow();
      const error = refusal(check(nestedIntrospection(INTROSPECTION_MAX_DEPTH + 1), {}, depthOnly));
      expect(error.extensions).toEqual(
        expect.objectContaining({
          code: ErrorCode.QUERY_TOO_COMPLEX,
          limit: "depth",
          max: INTROSPECTION_MAX_DEPTH,
          actual: INTROSPECTION_MAX_DEPTH + 1,
        })
      );
    });

    it("refuses nested introspection that costs more than the limit", () => {
      const error = refusal(check(nestedIntrospection(INTROSPECTION_MAX_DEPTH), {}, defaults));
      expect(error.extensions).toEqual(
        expect.objectContaining({ code: ErrorCode.QUERY_TOO_COMPLEX, limit: "cost" })
      );
    });

    it("leaves invalid variables to execution, which refuses them", () => {
      expect(
        check(`query Q($take: Int) { players(take: $take) { id } }`, { take: "many" })
      ).not.toThrow();
    });

    it("refuses an operation with more nodes than the cost walker visits", () => {
      const fields = Array.from({ length: 10_001 }, (_, i) => `f${i}: __typename`).join(" ");
      const error = refusal(check(`{ club(id: "1") { ${fields} } }`));
      expect(error.extensions).toEqual(
        expect.objectContaining({ code: ErrorCode.QUERY_TOO_COMPLEX, limit: "cost" })
      );
    });
  });
});
