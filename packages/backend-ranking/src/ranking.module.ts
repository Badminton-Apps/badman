import { DatabaseModule } from "@badman/backend-database";
import { QueueModule } from "@badman/backend-queue";
import { Module } from "@nestjs/common";
import {
  CalculationService,
  PlaceService,
  PointsService,
  RankingSystemService,
  UpdateRankingService,
} from "./services";
import { BelgiumFlandersPlacesModule } from "@badman/belgium-flanders-places";
import { BelgiumFlandersPointsModule } from "@badman/belgium-flanders-points";
import { ConfigModule } from "@nestjs/config";

/**
 * The ranking services. Registers no routes, so the workers can load it
 * without the API's authorization guards; the routes are in
 * RankingRoutesModule (BAD-489).
 */
@Module({
  imports: [
    DatabaseModule,
    QueueModule,
    BelgiumFlandersPlacesModule,
    BelgiumFlandersPointsModule,
    ConfigModule,
  ],
  providers: [
    PointsService,
    CalculationService,
    PlaceService,
    RankingSystemService,
    UpdateRankingService,
  ],
  exports: [
    CalculationService,
    PointsService,
    PlaceService,
    RankingSystemService,
    UpdateRankingService,
  ],
})
export class RankingModule {}
