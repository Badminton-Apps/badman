import { AuthorizationModule } from "@badman/backend-authorization";
import { ConfigType } from "@badman/utils";
import { ApolloDriver } from "@nestjs/apollo";
import { Module } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { GraphQLModule } from "@nestjs/graphql";
import { graphqlModuleOptions } from "./graphql-module-options";
import { LoadersModule } from "./loaders";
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
      useFactory: async (config: ConfigService<ConfigType>) => graphqlModuleOptions(config),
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
