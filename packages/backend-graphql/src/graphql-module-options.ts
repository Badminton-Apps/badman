import type { ApolloServerPlugin } from "@apollo/server";
import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from "@apollo/server/plugin/landingPage/default";
import { ApolloServerPluginSchemaReporting } from "@apollo/server/plugin/schemaReporting";
import { ApolloServerPluginUsageReporting } from "@apollo/server/plugin/usageReporting";
import { ConfigType } from "@badman/utils";
import { ConfigService } from "@nestjs/config";
import { GqlModuleOptions } from "@nestjs/graphql";
import { join } from "node:path";
import { graphqlServerSettings } from "./graphql-server-settings";
import { queryLimitsPlugin } from "./query-limits/query-limits.plugin";
import { ResilientDateTimeScalar } from "./scalars";
import { createFormatError } from "./utils/format-error";

/**
 * The options of the API's GraphQL module, apart from the driver. A function, so
 * tests can start a GraphQL module with the same options (BAD-486).
 */
export function graphqlModuleOptions(
  config: ConfigService<ConfigType>
): Omit<GqlModuleOptions, "driver"> {
  const plugins: ApolloServerPlugin[] = [];
  const env = config.get<string>("NODE_ENV");
  const settings = graphqlServerSettings({
    env,
    introspection: config.get<boolean | string>("GRAPHQL_INTROSPECTION"),
    maxDepth: config.get<number | string>("GRAPHQL_MAX_DEPTH"),
    maxCost: config.get<number | string>("GRAPHQL_MAX_COST"),
  });
  // Refuses queries over the depth or cost limit before any resolver runs (BAD-487).
  plugins.push(queryLimitsPlugin(settings.queryLimits));

  if (env !== "production") {
    plugins.push(ApolloServerPluginLandingPageLocalDefault({ footer: false }));
  } else {
    plugins.push(
      ApolloServerPluginLandingPageProductionDefault({
        graphRef: config.get<string>("APOLLO_GRAPH_REF"),
        footer: true,
      })
    );
    plugins.push(ApolloServerPluginSchemaReporting());
    plugins.push(
      ApolloServerPluginUsageReporting({
        sendVariableValues: settings.sendVariableValues,
      })
    );
  }

  return {
    // CORS is set on the HTTP server in apps/api/src/main.ts.
    playground: false,
    introspection: settings.introspection,
    includeStacktraceInErrorResponses: settings.includeStacktraceInErrorResponses,
    autoSchemaFile: join(process.cwd(), "schema.gql"),
    buildSchemaOptions: {
      scalarsMap: [{ type: Date, scalar: ResilientDateTimeScalar }],
    },
    context: ({ req }: { req: unknown }) => ({ req }),
    // Field resolvers declare who may read them like queries do, and the global guards
    // check that declaration on every call (BAD-486). PermGuard checks the token once per request.
    fieldResolverEnhancers: ["guards"],
    // Errors clients react to carry a registry code; anything else reaches a deployed
    // API's clients as INTERNAL_ERROR with a generic message (BAD-477).
    formatError: createFormatError({ hideInternalMessages: settings.hideInternalMessages }),
    plugins,
  } as Omit<GqlModuleOptions, "driver">;
}
