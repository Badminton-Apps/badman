import { DatabaseModule } from "@badman/backend-database";
import { QueueModule } from "@badman/backend-queue";
import { Module } from "@nestjs/common";
import { ScriptConfigModule } from "../../config";
import { RepairIncompleteResultPushesService } from "./repair-incomplete-result-pushes.service";

/** Kept apart from ScriptModule so other scripts do not connect to the job queue. */
@Module({
  imports: [ScriptConfigModule, DatabaseModule, QueueModule],
  providers: [RepairIncompleteResultPushesService],
})
export class RepairScriptModule {}
