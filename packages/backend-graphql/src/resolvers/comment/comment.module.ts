import { DatabaseModule } from "@badman/backend-database";
import { NotificationsModule } from "@badman/backend-notifications";
import { Module } from "@nestjs/common";
import { LoadersModule } from "../../loaders";
import { CommentResolver } from "./comment.resolver";

@Module({
  imports: [NotificationsModule, DatabaseModule, LoadersModule],
  providers: [CommentResolver],
})
export class CommentResolverModule {}
