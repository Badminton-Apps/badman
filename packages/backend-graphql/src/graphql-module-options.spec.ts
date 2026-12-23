import {
  LoggedIn,
  PermGuard,
  PolicyGuard,
  Public,
  TokenVerifier,
} from "@badman/backend-authorization";
import { ConfigType } from "@badman/utils";
import { ApolloDriver } from "@nestjs/apollo";
import { INestApplication, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import {
  Field,
  GraphQLModule,
  ID,
  ObjectType,
  Query,
  ResolveField,
  Resolver,
} from "@nestjs/graphql";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { GraphQLError, GraphQLFormattedError } from "graphql";
import { graphqlModuleOptions } from "./graphql-module-options";
import { INTERNAL_ERROR_MESSAGE } from "./utils/format-error";

@ObjectType("GuardedThing")
class Thing {
  @Field(() => ID)
  id!: string;
}

@Resolver(() => Thing)
class ThingResolver {
  @Public()
  @Query(() => Thing)
  thing(): Thing {
    return { id: "thing-1" };
  }

  @Public()
  @ResolveField(() => String, { nullable: true })
  open(): string {
    return "open";
  }

  @LoggedIn()
  @ResolveField(() => String, { nullable: true })
  own(): string {
    return "own";
  }

  // No marker on purpose: the guard must refuse it.
  @ResolveField(() => String, { nullable: true })
  unmarked(): string {
    return "unmarked";
  }
}

/**
 * Field markers are only enforced because the module runs the global guards on
 * field resolvers (`fieldResolverEnhancers`). This starts a GraphQL module with
 * the API's own options and both global guards, so removing that option fails
 * here (BAD-486).
 */
describe("GraphQL module options: guards on field resolvers", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const config = { get: () => undefined } as unknown as ConfigService<ConfigType>;
    const module = await Test.createTestingModule({
      imports: [
        GraphQLModule.forRoot({
          driver: ApolloDriver,
          ...graphqlModuleOptions(config),
          // Keep the generated schema in memory instead of writing schema.gql.
          autoSchemaFile: true,
        }),
      ],
      providers: [
        ThingResolver,
        { provide: TokenVerifier, useValue: { verify: jest.fn() } },
        { provide: APP_GUARD, useClass: PermGuard },
        { provide: APP_GUARD, useClass: PolicyGuard },
      ],
    }).compile();

    app = module.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await (app as NestFastifyApplication).getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function query(source: string) {
    const response = await (app as NestFastifyApplication).inject({
      method: "POST",
      url: "/graphql",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ query: source }),
    });
    return response.json() as {
      data?: { thing: Record<string, string | null> | null };
      errors?: { path?: string[]; extensions?: { code?: string } }[];
    };
  }

  it("resolves a public field for an anonymous caller", async () => {
    const result = await query("{ thing { id open } }");

    expect(result.errors).toBeUndefined();
    expect(result.data?.thing).toEqual({ id: "thing-1", open: "open" });
  });

  it("refuses a logged-in field to an anonymous caller, and only that field", async () => {
    const result = await query("{ thing { id open own } }");

    expect(result.data?.thing).toEqual({ id: "thing-1", open: "open", own: null });
    expect(result.errors).toEqual([
      expect.objectContaining({
        path: ["thing", "own"],
        extensions: expect.objectContaining({ code: "UNAUTHENTICATED" }),
      }),
    ]);
  });

  it("refuses a field resolver without a marker", async () => {
    const result = await query("{ thing { id unmarked } }");

    expect(result.data?.thing).toEqual({ id: "thing-1", unmarked: null });
    expect(result.errors).toEqual([
      expect.objectContaining({
        path: ["thing", "unmarked"],
        extensions: expect.objectContaining({ code: "PERMISSION_DENIED" }),
      }),
    ]);
  });
});

/**
 * Unclassified errors reach clients of a deployed API as INTERNAL_ERROR with a
 * generic message; developers still see the real message locally (BAD-477).
 */
describe("GraphQL module options: messages of unclassified errors", () => {
  function formatPlainError(env: string) {
    const config = {
      get: (key: string) => (key === "NODE_ENV" ? env : undefined),
    } as unknown as ConfigService<ConfigType>;
    const { formatError } = graphqlModuleOptions(config);
    const original = new Error('relation "Secret" does not exist');
    const error = new GraphQLError(original.message, {
      path: ["thing"],
      originalError: original,
      extensions: { code: "INTERNAL_SERVER_ERROR" },
    });
    const formatted: GraphQLFormattedError = {
      message: error.message,
      path: ["thing"],
      extensions: { code: "INTERNAL_SERVER_ERROR" },
    };
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    return formatError?.(formatted, error);
  }

  afterEach(() => jest.restoreAllMocks());

  it.each(["production", "staging"])("hides the message in %s", (env) => {
    const result = formatPlainError(env);

    expect(result?.message).toBe(INTERNAL_ERROR_MESSAGE);
    expect(result?.extensions?.["code"]).toBe("INTERNAL_ERROR");
  });

  it("keeps the message in development", () => {
    const result = formatPlainError("development");

    expect(result?.message).toBe('relation "Secret" does not exist');
    expect(result?.extensions?.["code"]).toBe("INTERNAL_ERROR");
  });
});
