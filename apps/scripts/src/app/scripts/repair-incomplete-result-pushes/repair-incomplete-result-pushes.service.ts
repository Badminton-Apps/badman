import {
  DrawCompetition,
  EncounterCompetition,
  EventCompetition,
  Game,
  Logging,
  SubEventCompetition,
} from "@badman/backend-database";
import { enterScoresJobId, requestEnterScores, SyncQueue } from "@badman/backend-queue";
import { LoggingAction } from "@badman/utils";
import { InjectQueue } from "@nestjs/bull";
import { Injectable, Logger } from "@nestjs/common";
import { Queue } from "bull";
import { readFile, writeFile } from "fs/promises";
import { Op, Sequelize, WhereOptions } from "sequelize";

/** One encounter in the reviewed list. The apply and report steps add to it. */
export interface RepairListEntry {
  encounterId: string;
  eventVisualCode: string | undefined;
  matchVisualCode: string | undefined;
  date: string | undefined;
  missingOrders: number[];
  /** Restored when the repair push is skipped or fails, so the retry cron leaves it alone. */
  previousScoresSyncedAt: string;
  requestedAt?: string;
  request?: string;
}

export interface RepairList {
  season: number;
  approvedBy?: string;
  entries: RepairListEntry[];
}

export type RepairOutcome =
  | "fresh"
  | "completed"
  | "already_complete"
  | "skipped"
  | "failed"
  | "pending"
  | "lost"
  | "not requested";

export interface RepairReportRow {
  encounterId: string;
  matchVisualCode: string | undefined;
  outcome: RepairOutcome;
  reason?: string;
}

const hasSetScore = (set: 1 | 2 | 3): WhereOptions => ({
  [`set${set}Team1`]: { [Op.ne]: null },
  [`set${set}Team2`]: { [Op.ne]: null },
  [Op.not]: { [`set${set}Team1`]: 0, [`set${set}Team2`]: 0 },
});

/** A played game (winner or a real set score) that no push ever placed on a form row. */
const playedWithoutRow: WhereOptions = {
  visualCode: null,
  [Op.or]: [{ winner: { [Op.gt]: 0 } }, hasSetScore(1), hasSetScore(2), hasSetScore(3)],
};

@Injectable()
export class RepairIncompleteResultPushesService {
  private readonly logger = new Logger(RepairIncompleteResultPushesService.name);

  constructor(@InjectQueue(SyncQueue) private readonly syncQueue: Queue) {}

  /** Read-only: every pushed encounter of the season with a played game missing on toernooi.nl. */
  async findAffected(season: number): Promise<RepairListEntry[]> {
    const encounters = await EncounterCompetition.findAll({
      where: { finished: true, scoresSyncedAt: { [Op.ne]: null } },
      attributes: ["id", "visualCode", "date", "scoresSyncedAt"],
      include: [
        {
          model: DrawCompetition,
          required: true,
          attributes: ["id"],
          include: [
            {
              model: SubEventCompetition,
              required: true,
              attributes: ["id"],
              include: [
                {
                  model: EventCompetition,
                  required: true,
                  attributes: ["id", "visualCode"],
                  where: { season },
                },
              ],
            },
          ],
        },
        { model: Game, required: true, attributes: ["id", "order"], where: playedWithoutRow },
      ],
      order: [["date", "ASC"]],
    });

    return encounters.map((encounter) => ({
      encounterId: encounter.id,
      eventVisualCode:
        encounter.drawCompetition?.subEventCompetition?.eventCompetition?.visualCode ?? undefined,
      matchVisualCode: encounter.visualCode ?? undefined,
      date: encounter.date ? new Date(encounter.date).toISOString() : undefined,
      missingOrders: (encounter.games ?? [])
        .map((game) => game.order)
        .filter((order): order is number => order != null)
        .sort((a, b) => a - b),
      previousScoresSyncedAt: new Date(encounter.scoresSyncedAt as Date).toISOString(),
    }));
  }

  async writeList(path: string, season: number): Promise<RepairList> {
    const list: RepairList = { season, entries: await this.findAffected(season) };
    await writeFile(path, JSON.stringify(list, null, 2));
    this.logger.log(`Wrote ${list.entries.length} encounters to ${path}; nothing was changed`);
    return list;
  }

  /**
   * Requests a push for exactly the encounters in the reviewed list. The push itself decides,
   * per encounter, whether toernooi.nl may be completed or must be left alone.
   */
  async apply(path: string, approvedBy: string): Promise<RepairList> {
    if (!approvedBy.trim()) {
      throw new Error("The repair needs a recorded approval (who approved it and where)");
    }
    const list = await this.readList(path);
    list.approvedBy = approvedBy;

    for (const entry of list.entries) {
      const encounter = await EncounterCompetition.findByPk(entry.encounterId, {
        attributes: ["id", "scoresSyncedAt"],
      });
      if (!encounter?.scoresSyncedAt) {
        entry.request = "not requested: no longer marked as synced";
        continue;
      }
      await encounter.update({ scoresSyncedAt: null });
      const request = await requestEnterScores(this.syncQueue, entry.encounterId, {
        dataChangedAt: new Date(),
      });
      entry.requestedAt = new Date().toISOString();
      entry.request =
        request.outcome === "skipped" ? `skipped: ${request.reason}` : request.outcome;
      this.logger.log(
        `Encounter ${entry.matchVisualCode} (${entry.encounterId}): ${entry.request}`
      );
      // The list on disk is the record of what was requested, even if the run stops halfway.
      await writeFile(path, JSON.stringify(list, null, 2));
    }

    await writeFile(path, JSON.stringify(list, null, 2));
    return list;
  }

  /**
   * Outcome per requested encounter, from the push records written after the request. A skip
   * or a final failure gets its previous sync mark back.
   */
  async report(path: string): Promise<RepairReportRow[]> {
    const list = await this.readList(path);
    const rows: RepairReportRow[] = [];

    for (const entry of list.entries) {
      const row = await this.outcomeOf(entry);
      if (row.outcome === "skipped" || row.outcome === "failed") {
        await this.restoreSyncMark(entry);
      }
      rows.push(row);
    }

    await writeFile(path.replace(/\.json$/, "") + ".report.json", JSON.stringify(rows, null, 2));
    const counts = rows.reduce<Record<string, number>>(
      (acc, row) => ({ ...acc, [row.outcome]: (acc[row.outcome] ?? 0) + 1 }),
      {}
    );
    this.logger.log(`Repair report: ${JSON.stringify(counts)}`);
    return rows;
  }

  private async outcomeOf(entry: RepairListEntry): Promise<RepairReportRow> {
    const base = { encounterId: entry.encounterId, matchVisualCode: entry.matchVisualCode };
    if (!entry.requestedAt) {
      return { ...base, outcome: "not requested", reason: entry.request };
    }

    const [record] = await Logging.findAll({
      where: {
        action: [LoggingAction.ResultPushed, LoggingAction.ResultPushSkipped],
        createdAt: { [Op.gte]: new Date(entry.requestedAt) },
        [Op.and]: [Sequelize.where(Sequelize.literal(`"meta"->>'encounterId'`), entry.encounterId)],
      },
      order: [["createdAt", "DESC"]],
      limit: 1,
    });
    const meta = (record?.meta ?? {}) as { mode?: RepairOutcome; reason?: string };
    if (record?.action === LoggingAction.ResultPushed) {
      return { ...base, outcome: meta.mode ?? "fresh" };
    }
    if (record?.action === LoggingAction.ResultPushSkipped) {
      return { ...base, outcome: "skipped", reason: meta.reason };
    }

    const job = await this.syncQueue.getJob(enterScoresJobId(entry.encounterId));
    if (!job) {
      // A completed EnterScores job is removed (its policy in job-policy.ts), so without a
      // record the encounter itself says whether the push finished.
      const encounter = await EncounterCompetition.findByPk(entry.encounterId, {
        attributes: ["id", "scoresSyncedAt"],
      });
      return encounter?.scoresSyncedAt
        ? { ...base, outcome: "fresh", reason: "pushed, but no push record was written" }
        : { ...base, outcome: "lost", reason: "no job and no push record; apply it again" };
    }
    const state = await job.getState();
    if (state === "failed") {
      return { ...base, outcome: "failed", reason: job.failedReason };
    }
    return { ...base, outcome: "pending", reason: state };
  }

  private async restoreSyncMark(entry: RepairListEntry): Promise<void> {
    const encounter = await EncounterCompetition.findByPk(entry.encounterId, {
      attributes: ["id", "scoresSyncedAt"],
    });
    // A later successful push sets its own mark; never overwrite that one.
    if (!encounter || encounter.scoresSyncedAt) return;
    await encounter.update({ scoresSyncedAt: new Date(entry.previousScoresSyncedAt) });
  }

  private async readList(path: string): Promise<RepairList> {
    return JSON.parse(await readFile(path, "utf8")) as RepairList;
  }
}
