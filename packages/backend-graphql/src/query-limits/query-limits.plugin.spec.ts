import { ApolloServer } from "@apollo/server";
import { getIntrospectionQuery } from "graphql";
import { createFormatError } from "../utils/format-error";
import { ErrorCode } from "../utils/error-codes";
import { DEFAULT_QUERY_MAX_COST, DEFAULT_QUERY_MAX_DEPTH } from "./query-limits";
import { queryLimitsPlugin } from "./query-limits.plugin";

const typeDefs = `
  type Query { players(take: Int): [Player!]! }
  type Player { id: ID! club: Club }
  type Club { id: ID! players: [Player!] }
`;

const resolve = jest.fn(() => [{ id: "p1", club: { id: "c1", players: [] } }]);

const serverWith = (maxDepth: number, maxCost: number) =>
  new ApolloServer({
    typeDefs,
    resolvers: { Query: { players: resolve } },
    plugins: [queryLimitsPlugin({ maxDepth, maxCost })],
    formatError: createFormatError({ hideInternalMessages: true, logger: { error: jest.fn() } }),
  });
const server = serverWith(3, 100);
const defaultServer = serverWith(DEFAULT_QUERY_MAX_DEPTH, DEFAULT_QUERY_MAX_COST);

const run = (query: string, variables?: Record<string, unknown>) =>
  server.executeOperation({ query, variables });

describe("queryLimitsPlugin (BAD-487)", () => {
  beforeAll(() => Promise.all([server.start(), defaultServer.start()]));
  afterAll(() => Promise.all([server.stop(), defaultServer.stop()]));
  beforeEach(() => resolve.mockClear());

  it("runs an operation within the limits", async () => {
    const response = await run(`{ players(take: 5) { id club { id } } }`);
    expect(response.body.kind === "single" && response.body.singleResult.errors).toBeUndefined();
    expect(resolve).toHaveBeenCalled();
  });

  it("refuses a deep operation with QUERY_TOO_COMPLEX and 400, before any resolver", async () => {
    const response = await run(`{ players { club { players { id } } } }`);

    expect(response.http.status).toBe(400);
    expect(response.body.kind === "single" && response.body.singleResult.errors).toEqual([
      expect.objectContaining({
        extensions: expect.objectContaining({
          code: ErrorCode.QUERY_TOO_COMPLEX,
          limit: "depth",
          max: 3,
          actual: 4,
        }),
      }),
    ]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("refuses a costly operation with QUERY_TOO_COMPLEX", async () => {
    const response = await run(`query Q($take: Int) { players(take: $take) { club { id } } }`, {
      take: 80,
    });

    expect(response.http.status).toBe(400);
    expect(response.body.kind === "single" && response.body.singleResult.errors).toEqual([
      expect.objectContaining({
        extensions: expect.objectContaining({ code: ErrorCode.QUERY_TOO_COMPLEX, limit: "cost" }),
      }),
    ]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("answers the introspection query that type generation sends, with the default limits", async () => {
    const response = await defaultServer.executeOperation({ query: getIntrospectionQuery() });
    expect(response.body.kind === "single" && response.body.singleResult.errors).toBeUndefined();
  });
});
