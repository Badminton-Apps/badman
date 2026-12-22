import {
  ApolloServerPluginLandingPageLocalDefault,
  ApolloServerPluginLandingPageProductionDefault,
} from "@apollo/server/plugin/landingPage/default";
import { AuthorizationModule } from "@badman/backend-authorization";
import type { ApolloServerPlugin } from "@apollo/server";
import { ApolloDriver } from "@nestjs/apollo";
import { Module } from "@nestjs/common";
import { GqlModuleOptions, GraphQLModule } from "@nestjs/graphql";

import { ApolloServerPluginSchemaReporting } from "@apollo/server/plugin/schemaReporting";
import { ApolloServerPluginUsageReporting } from "@apollo/server/plugin/usageReporting";

import { ConfigType } from "@badman/utils";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { join } from "node:path";
import { LoadersModule } from "./loaders";
import { ResilientDateTimeScalar } from "./scalars";
import { createFormatError } from "./utils/format-error";
import { graphqlServerSettings } from "./graphql-server-settings";
import { queryLimitsPlugin } from "./query-limits/query-limits.plugin";
import {
  AvailabilityModule,
  ClubResolverModule,
  CommentResolverModule,
  EventResolverModule,
  FaqResolverModule,
  GameResolverModule,
  LocationResolverModule,
  NotificationResolverModule,
  PlayerResolverModule,
  RankingResolverModule,
  SecurityResolverModule,
  SoftDeleteResolverModule,
  TeamResolverModule,
} from "./resolvers";
import { CronJobResolverModule } from "./resolvers/cronJobs/cronJob.module";
import { SettingResolverModule } from "./resolvers/setting/setting.module";
import { ServiceResolverModule } from "./resolvers/services/serice.module";
import { QueueResolverModule } from "./resolvers/queue/queue.module";

@Module({
  imports: [
    GraphQLModule.forRootAsync({
      driver: ApolloDriver,
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: async (config: ConfigService<ConfigType>) => {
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
        } else if (env === "production") {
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
          // check that declaration on every call (BAD-486). PermGuard does its work once per request.
          fieldResolverEnhancers: ["guards"],
          // Messages of unclassified errors stay visible until BAD-477 classifies them.
          formatError: createFormatError({ hideInternalMessages: false }),
          plugins,
        } as Omit<GqlModuleOptions, "driver">;
      },
    }),
    AuthorizationModule,
    TeamResolverModule,
    FaqResolverModule,
    ClubResolverModule,
    CommentResolverModule,
    RankingResolverModule,
    LocationResolverModule,
    SoftDeleteResolverModule,
    AvailabilityModule,
    EventResolverModule,
    SecurityResolverModule,
    GameResolverModule,
    PlayerResolverModule,
    NotificationResolverModule,
    ServiceResolverModule,
    CronJobResolverModule,
    QueueResolverModule,
    SettingResolverModule,
    LoadersModule,
  ],
  exports: [LoadersModule],
})
export class GrapqhlModule {}
