import { CronJob, RankingSystem } from "@badman/backend-database";
import {
  jobOptions,
  RankingQueue,
  Ranking,
  SyncQueue,
  UpdateRankingJob,
} from "@badman/backend-queue";
import { ConfigType, getRankingPeriods, isFederationRankingSystem } from "@badman/utils";
import { InjectQueue } from "@nestjs/bull";
import { Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SchedulerRegistry } from "@nestjs/schedule";
import { Queue } from "bull";
import { CronJob as Job } from "cron";
import moment from "moment";

@Injectable()
export class CronService implements OnModuleInit {
  private readonly logger = new Logger(CronService.name);

  constructor(
    @InjectQueue(SyncQueue) private readonly syncQ: Queue,
    @InjectQueue(RankingQueue) private readonly rankQ: Queue,
    private readonly schedulerRegistry: SchedulerRegistry,
    readonly configSerive: ConfigService<ConfigType>
  ) {}

  async onModuleInit() {
    this.logger.verbose("Scheduling crons");

    this._deleteAllJobs();

    await this.queueSystems();
    await this.queueCrons();

    this._logIntervals();
  }

  async queueCrons() {
    const syncJobs = await CronJob.findAll({
      where: {
        type: "sync",
        active: true,
      },
    });

    for (const job of syncJobs) {
      this._queueSyncJob(job);
    }
  }

  async queueSystems() {
    const rankingJobs = await CronJob.findAll({
      where: {
        type: "ranking",
        active: true,
      },
    });

    await this._queueJobsForSystems(rankingJobs);
    for (const job of rankingJobs) {
      this._queueRankingJob(job);
    }
  }

  async runJob(job: CronJob): Promise<void> {
    if (!job.meta?.queueName || !job.meta?.jobName) {
      throw new Error(`Job ${job.name} is missing queueName or jobName in meta`);
    }

    this.logger.log(`Manually triggering job ${job.name}`);
    await this._addUnlessQueued(job);
  }

  /**
   * Queues the cron job's job with its policy from `jobOptions` (spec 041, FR-031), unless one is
   * already waiting, running or waiting for a retry. Waits for the queue, so a Redis error reaches
   * the caller (FR-034).
   */
  private async _addUnlessQueued(job: CronJob): Promise<void> {
    const meta = job.meta;
    if (!meta?.queueName || !meta.jobName) {
      throw new Error(`Job ${job.name} is missing queueName or jobName in meta`);
    }

    const queue = this._getQueue(meta.queueName);

    // A job in its retry backoff is delayed: count it, or the next tick queues a second one.
    const queuedJobs = await queue.getJobs(["active", "waiting", "delayed"]);
    if (queuedJobs.some((j) => j?.name === meta.jobName)) {
      this.logger.verbose(`Job ${job.name} already queued or running`);
      return;
    }

    await queue.add(meta.jobName, meta.arguments, jobOptions(meta.jobName));
  }

  /** Cron swallows a failed tick, so log it ourselves with the job it was for. */
  private _onTickError(job: CronJob) {
    return (error: unknown) =>
      this.logger.error(
        `Cron ${job.name} failed to queue its job`,
        error instanceof Error ? error.stack : String(error)
      );
  }

  private _getQueue(queueName: string) {
    switch (queueName) {
      case SyncQueue:
        return this.syncQ;
      case RankingQueue:
        return this.rankQ;
      default:
        throw new Error(`Queue ${queueName} not found`);
    }
  }
  private _logIntervals() {
    const jobs = this.schedulerRegistry.getCronJobs();
    jobs.forEach((value, key) => {
      let next;
      try {
        next = value.nextDates(1);
      } catch (e) {
        next = "error: next fire date is in the past!";
      }
      this.logger.debug(`job: ${key} -> next: ${next}`);
    });
  }

  private _deleteAllJobs() {
    const jobs = this.schedulerRegistry.getCronJobs();
    jobs.forEach((value, key) => {
      value.stop();
      this.schedulerRegistry.deleteCronJob(key);
    });
  }

  private _queueSyncJob(job: CronJob) {
    if (!job.meta?.queueName) {
      throw new Error(`Queue name not found for job ${job.name}`);
    }

    const j = Job.from({
      cronTime: job.cronTime,
      onTick: async () => {
        this.logger.verbose(`Queueing ${job.name}`);
        if (!job.meta) {
          throw new Error(`Meta not found for job ${job.name}`);
        }

        await this._addUnlessQueued(job);
      },
      errorHandler: this._onTickError(job),
      timeZone: "Europe/Brussels",
    });

    this.schedulerRegistry.addCronJob(job.name, j);
    j.start();

    this.logger.verbose(`Cron ${job.name} scheduled at ${job.cronTime}`);
  }

  private async _queueJobsForSystems(jobs: CronJob[]) {
    const systems = await RankingSystem.findAll();

    // find or create jobs for each system
    for (const system of systems) {
      const jobName = `Update Ranking ${system.name}`;
      const job = jobs.find((j) => j.name === jobName);
      const cronTime = "0 14 * * *";

      if (job) {
        job.cronTime = cronTime;
        // Never for the system the ranking sync fills (BAD-405): switch off a
        // job created before, so it is not scheduled.
        if (isFederationRankingSystem(system)) {
          job.active = false;
          jobs.splice(jobs.indexOf(job), 1);
        }
        await job.save();
        continue;
      }

      const [newJob] = await CronJob.findOrCreate({
        where: {
          name: jobName,
          type: "ranking",
        },
        defaults: {
          name: jobName,
          cronTime,
          running: false,
          type: "ranking",
          // Never for the system the ranking sync fills (BAD-405).
          active: system.calculateUpdates && !isFederationRankingSystem(system),
          meta: {
            queueName: RankingQueue,
            jobName: Ranking.UpdateRanking,
            arguments: {
              systemId: system.id,
              // the points are calculated when running sync
              calculatePoints: false,
              recalculatePoints: false,
            } as UpdateRankingJob,
          },
        },
      });

      if (newJob.active) {
        jobs.push(newJob);
      }
    }

    this.logger.verbose(`Removing old jobs`);

    // remove jobs starting with name 'Update Ranking" for systems that are not in the database anymore
    const jobNames = jobs.map((j) => j.name).filter((j) => j.startsWith("Update Ranking"));
    const systemNames = systems.map((s) => `Update Ranking ${s.name}`);

    const toRemove = jobNames.filter((j) => !systemNames.includes(j));

    for (const job of toRemove) {
      this.logger.verbose(`Removing job ${job}`);
      await CronJob.destroy({
        where: {
          name: job,
        },
      });
    }
  }

  private _queueRankingJob(job: CronJob) {
    if (!job.meta?.queueName) {
      throw new Error(`Queue name not found for job ${job.name}`);
    }

    const j = Job.from({
      cronTime: job.cronTime,
      onTick: async () => {
        this.logger.verbose(`Queueing ${job.name}`);

        if (!job.meta) {
          throw new Error(`Meta not found for job ${job.name}`);
        }

        const system = await RankingSystem.findByPk(
          (job.meta.arguments as unknown as { systemId: string }).systemId
        );

        if (!system) {
          throw new Error(`System not found`);
        }

        const hasUpdates =
          getRankingPeriods(
            system,
            // calculation is always updated when the update is run, so we can check since the last update
            moment(system.calculationLastUpdate),
            moment()
          ).length > 0;

        if (!hasUpdates) {
          this.logger.verbose(`No updates for ${job.name} on ${moment().format("llll")}`);
          return;
        }

        await this._addUnlessQueued(job);
      },
      errorHandler: this._onTickError(job),
      timeZone: "Europe/Brussels",
    });

    this.schedulerRegistry.addCronJob(job.name, j);
    j.start();

    this.logger.verbose(`Cron ${job.name} scheduled at ${job.cronTime}`);
  }
}
