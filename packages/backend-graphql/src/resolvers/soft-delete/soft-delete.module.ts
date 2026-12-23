import { DatabaseModule } from "@badman/backend-database";
import { Module } from "@nestjs/common";
import { SoftDeleteResolver } from "./soft-delete.resolver";

@Module({
  imports: [DatabaseModule],
  providers: [SoftDeleteResolver],
})
export class SoftDeleteResolverModule {}
