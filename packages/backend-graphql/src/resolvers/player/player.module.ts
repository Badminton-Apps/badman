import { LoadersModule } from "../../loaders";
import { DatabaseModule } from "@badman/backend-database";
import { Module } from "@nestjs/common";
import {
  GamePlayersResolver,
  PlayerClubResolver,
  PlayersResolver,
  PlayerTeamResolver,
} from "./player.resolver";
import { PlayerAssociationService } from "./player-association.service";
import { RankingModule } from "@badman/backend-ranking";
import { Auth0UserinfoService } from "@badman/backend-authorization";
import { ConfigModule } from "@nestjs/config";
import { ProfileClaimResolver, ProfileClaimService } from "./profile-claim";

@Module({
  imports: [DatabaseModule, RankingModule, LoadersModule, ConfigModule],
  providers: [
    PlayersResolver,
    PlayerClubResolver,
    GamePlayersResolver,
    PlayerTeamResolver,
    PlayerAssociationService,
    ProfileClaimResolver,
    ProfileClaimService,
    Auth0UserinfoService,
  ],
})
export class PlayerResolverModule {}
