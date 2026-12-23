import { holds, Permission, Public } from "@badman/backend-authorization";
import { Player } from "@badman/backend-database";
import { ConfigType } from "@badman/utils";
import {
  Body,
  Controller,
  ForbiddenException,
  Logger,
  NotFoundException,
  Post,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { QueueJobRequest, QueueJobService } from "./queue-job.service";

/**
 * Development only: queues a job without a login, as the player in
 * `DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID`, for local scripts
 * (docs/enter-scores-local-browser.md). `AppModule` registers this controller
 * only when `NODE_ENV` is `development`; the handler checks it again.
 */
@Controller()
export class DevQueueJobController {
  private readonly logger = new Logger(DevQueueJobController.name);

  constructor(
    private queueJobs: QueueJobService,
    private configService: ConfigService<ConfigType>
  ) {}

  @Public()
  @Post("dev/queue-job")
  async queueJobAsDevPlayer(@Body() args: QueueJobRequest) {
    const allowNoAuth = this.configService.get("DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH");
    const asPlayerId = this.configService.get("DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID");
    if (
      this.configService.get("NODE_ENV") !== "development" ||
      !(allowNoAuth === true || allowNoAuth === "true") ||
      !asPlayerId
    ) {
      throw new NotFoundException();
    }

    const devUser = await Player.findByPk(asPlayerId);
    if (!devUser || !(await holds(devUser, Permission.ChangeJob))) {
      throw new ForbiddenException("DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID needs change:job");
    }

    this.logger.warn(
      `[DEV ONLY] Unauthenticated queue-job: impersonating player ${asPlayerId}. Never enable in production.`
    );
    return this.queueJobs.add(devUser.id, args);
  }
}
