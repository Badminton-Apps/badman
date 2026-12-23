import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { JwtModule } from "@nestjs/jwt";
import { PermGuard } from "./decorators";
import { PolicyGuard } from "./guards";
import { TokenVerifier } from "./services/token-verifier.service";
@Module({
  imports: [
    ConfigModule,

    JwtModule.register({
      signOptions: { expiresIn: "30d" },
    }),
  ],
  providers: [
    TokenVerifier,
    // Order matters: PermGuard validates the token and sets the player,
    // PolicyGuard then checks the operation's authorization marker.
    {
      provide: APP_GUARD,
      useClass: PermGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PolicyGuard,
    },
  ],
  exports: [JwtModule, TokenVerifier],
})
export class AuthorizationModule {}
