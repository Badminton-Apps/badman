import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { RankingController, UploadRankingController } from "./controllers";
import { RankingModule } from "./ranking.module";

/**
 * The ranking upload and export routes. Only the API loads this module: the
 * API runs the authorization guards, the ranking and sync workers do not, so
 * the workers load RankingModule for its services only (BAD-489).
 */
@Module({
  imports: [RankingModule, ConfigModule],
  controllers: [UploadRankingController, RankingController],
})
export class RankingRoutesModule {}
