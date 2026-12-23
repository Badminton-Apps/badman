import { CacheModule } from "@badman/backend-cache";
import { ConfigType } from "@badman/utils";
import { Logger, Module, OnApplicationBootstrap, OnModuleInit } from "@nestjs/common";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { SequelizeModule } from "@nestjs/sequelize";
import { slugifyModel } from "sequelize-slugify";
import { Model, Sequelize } from "sequelize-typescript";
import { Club, EventCompetition, EventTournament, Player, Team } from "./models";
import { SequelizeConfigProvider } from "./provider";
import { loadTest } from "./_testing/load-test";

/**
 * Generated slugs. A new slug also skips the slugs of soft-deleted records (paranoid: false,
 * BAD-475): an old link to a deleted record then never opens another record, and restoring a
 * record never runs into its slug being taken.
 */
export function slugifyModels() {
  slugifyModel(Player as unknown as Model, {
    source: ["firstName", "lastName", "memberId"],
    paranoid: false,
  });
  slugifyModel(EventCompetition as unknown as Model, { source: ["name"], paranoid: false });
  slugifyModel(EventTournament as unknown as Model, { source: ["name"], paranoid: false });
  slugifyModel(Club as unknown as Model, { source: ["name"], paranoid: false });
  slugifyModel(Team as unknown as Model, { source: ["name", "season"], paranoid: false });
}

@Module({
  imports: [
    SequelizeModule.forRootAsync({
      imports: [ConfigModule],
      useClass: SequelizeConfigProvider,
      inject: [ConfigService],
    }),
    ConfigModule,
    CacheModule,
  ],
})
export class DatabaseModule implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(DatabaseModule.name);

  // get sequelize instance
  constructor(
    private readonly configService: ConfigService<ConfigType>,
    private readonly sequelize: Sequelize
  ) {}

  async onModuleInit() {
    this.sequelize.options.logging = false;

    this.logger.debug("initialize addons");
    slugifyModels();
  }

  async onApplicationBootstrap() {
    // Deferred to bootstrap so EnrollmentModule.onModuleInit has registered
    // IndexCalculationService on EventEntry before test fixtures fire hooks.
    if (this.configService.get("NODE_ENV") === "test") {
      this.logger.log("Initializing test database");
      await this.sequelize.sync({ force: true });

      this.logger.log("Loading test data");
      await loadTest();
    }
  }
}
