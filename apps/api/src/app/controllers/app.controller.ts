import {
  AllowAnonymous,
  Authorize,
  globalClaim,
  Permission,
  Public,
  User,
} from "@badman/backend-authorization";
import { Player } from "@badman/backend-database";
import { PlannerService } from "@badman/backend-generator";
import { Body, Controller, Get, Logger, Post, Query, Res } from "@nestjs/common";
import { FastifyReply } from "fastify";
import versionPackage from "../../version.json";
import { QueueJobRequest, QueueJobService } from "./queue-job.service";

@Controller()
export class AppController {
  private readonly logger = new Logger(AppController.name);

  constructor(
    private queueJobs: QueueJobService,
    private planner: PlannerService
  ) {}

  @Authorize(globalClaim(Permission.ChangeJob))
  @Post("queue-job")
  async getQueueJob(@User() user: Player, @Body() args: QueueJobRequest) {
    this.logger.debug(`User (id: ${user.id}) adds job ${args.job} to queue ${args.queue}`);
    return this.queueJobs.add(user.id, args);
  }

  /**
   * Reports the version baked into this running build. Used by the deploy
   * pipeline to assert the live server actually serves the freshly-released
   * artifact (guards against a stale build cache silently shipping old code).
   */
  @Public()
  @Get("version")
  @AllowAnonymous()
  getVersion() {
    return { version: versionPackage.version };
  }

  // Public as before: clubs, halls, availability and teams of a season, no personal data.
  @Public()
  @Get("planner")
  async getPlanner(@Res() res: FastifyReply, @Query() query: { season: string }) {
    this.logger.debug("Generating planner");
    const result = await this.planner.getPlannerData(query.season);

    this.logger.debug(`Got ${Object.keys(result).length} clubs`);

    // Respond ok for now
    res.status(200).send(result);
  }
}
