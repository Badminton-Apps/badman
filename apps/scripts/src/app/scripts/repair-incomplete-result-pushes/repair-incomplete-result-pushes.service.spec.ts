import { EncounterCompetition, Game, Logging } from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { mkdtemp, readFile, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Op } from "sequelize";
import {
  RepairIncompleteResultPushesService,
  RepairListEntry,
} from "./repair-incomplete-result-pushes.service";

const mockRequestEnterScores = jest.fn();
jest.mock("@badman/backend-queue", () => ({
  ...jest.requireActual("@badman/backend-queue"),
  requestEnterScores: (...args: unknown[]) => mockRequestEnterScores(...args),
}));

const syncedAt = new Date("2026-11-22T13:08:00Z");

const affectedEncounter = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "enc-1",
    visualCode: "381",
    date: new Date("2026-11-22T10:00:00Z"),
    scoresSyncedAt: syncedAt,
    drawCompetition: { subEventCompetition: { eventCompetition: { visualCode: "88774B10" } } },
    games: [{ order: 3 }, { order: 2 }],
    ...overrides,
  }) as unknown as EncounterCompetition;

const entry = (overrides: Partial<RepairListEntry> = {}): RepairListEntry => ({
  encounterId: "enc-1",
  eventVisualCode: "88774B10",
  matchVisualCode: "381",
  date: "2026-11-22T10:00:00.000Z",
  missingOrders: [2, 3],
  previousScoresSyncedAt: syncedAt.toISOString(),
  ...overrides,
});

describe("RepairIncompleteResultPushesService", () => {
  const queue = { getJob: jest.fn() };
  let service: RepairIncompleteResultPushesService;
  let dir: string;

  beforeEach(async () => {
    service = new RepairIncompleteResultPushesService(queue as never);
    dir = await mkdtemp(join(tmpdir(), "repair-"));
    mockRequestEnterScores.mockResolvedValue({ outcome: "queued" });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  describe("findAffected", () => {
    it("lists synced encounters of the season that have played games without a row id", async () => {
      const findAll = jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue([affectedEncounter()]);

      const list = await service.findAffected(2026);

      expect(list).toEqual([entry()]);
      const options = findAll.mock.calls[0][0] as any;
      expect(options.where.finished).toBe(true);
      expect(options.where.scoresSyncedAt).toEqual({ [Op.ne]: null });
      expect(JSON.stringify(options.include)).toContain('"season":2026');

      const games = options.include.find((include: any) => include.model === Game);
      expect(games.required).toBe(true);
      expect(games.where.visualCode).toBeNull();
      const played = games.where[Op.or];
      expect(played[0]).toEqual({ winner: { [Op.gt]: 0 } });
      expect(played.slice(1)).toEqual(
        [1, 2, 3].map((set) => ({
          [`set${set}Team1`]: { [Op.ne]: null },
          [`set${set}Team2`]: { [Op.ne]: null },
          [Op.not]: { [`set${set}Team1`]: 0, [`set${set}Team2`]: 0 },
        }))
      );
    });

    it("requests no push", async () => {
      jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([affectedEncounter()]);

      await service.findAffected(2026);

      expect(mockRequestEnterScores).not.toHaveBeenCalled();
    });
  });

  describe("apply", () => {
    const writeList = async (entries: RepairListEntry[]) => {
      const path = join(dir, "list.json");
      await writeFile(path, JSON.stringify({ season: 2026, entries }));
      return path;
    };

    it("refuses to run without a recorded approval", async () => {
      const path = await writeList([entry()]);

      await expect(service.apply(path, "")).rejects.toThrow(/approval/);
      expect(mockRequestEnterScores).not.toHaveBeenCalled();
    });

    it("clears the sync mark and requests a push for every listed encounter, and nothing else", async () => {
      const update = jest.fn().mockResolvedValue(undefined);
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ ...affectedEncounter(), update } as never);
      const path = await writeList([entry()]);

      await service.apply(path, "Jeroen Casier, Slack 2026-12-01");

      expect(EncounterCompetition.findByPk).toHaveBeenCalledTimes(1);
      expect(EncounterCompetition.findByPk).toHaveBeenCalledWith("enc-1", expect.anything());
      expect(update).toHaveBeenCalledWith({ scoresSyncedAt: null });
      expect(mockRequestEnterScores).toHaveBeenCalledWith(queue, "enc-1", {
        dataChangedAt: expect.any(Date),
      });
    });

    it("records the approval and when each push was requested in the list file", async () => {
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ ...affectedEncounter(), update: jest.fn() } as never);
      const path = await writeList([entry()]);

      await service.apply(path, "Jeroen Casier, Slack 2026-12-01");

      const written = JSON.parse(await readFile(path, "utf8"));
      expect(written.approvedBy).toBe("Jeroen Casier, Slack 2026-12-01");
      expect(written.entries[0]).toMatchObject({
        requestedAt: expect.any(String),
        request: "queued",
      });
    });

    it("skips an encounter that is no longer marked as synced", async () => {
      const update = jest.fn();
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ ...affectedEncounter({ scoresSyncedAt: null }), update } as never);
      const path = await writeList([entry()]);

      await service.apply(path, "approved");

      expect(update).not.toHaveBeenCalled();
      expect(mockRequestEnterScores).not.toHaveBeenCalled();
      const written = JSON.parse(await readFile(path, "utf8"));
      expect(written.entries[0].request).toBe("not requested: no longer marked as synced");
    });
  });

  describe("report", () => {
    const requestedAt = "2026-12-01T09:00:00.000Z";

    const appliedList = async (overrides: Partial<RepairListEntry> = {}) => {
      const path = join(dir, "list.json");
      await writeFile(
        path,
        JSON.stringify({
          season: 2026,
          approvedBy: "approved",
          entries: [entry({ requestedAt, request: "queued", ...overrides })],
        })
      );
      return path;
    };

    const auditRow = (action: LoggingAction, meta: Record<string, unknown>) =>
      ({
        action,
        meta: { encounterId: "enc-1", ...meta },
        createdAt: new Date(),
      }) as unknown as Logging;

    it.each([
      ["completed", LoggingAction.ResultPushed, { mode: "completed" }],
      ["already_complete", LoggingAction.ResultPushed, { mode: "already_complete" }],
      ["fresh", LoggingAction.ResultPushed, { mode: "fresh" }],
    ])("reports %s from the push record", async (outcome, action, meta) => {
      jest.spyOn(Logging, "findAll").mockResolvedValue([auditRow(action, meta)]);
      const path = await appliedList();

      const report = await service.report(path);

      expect(report[0]).toMatchObject({ encounterId: "enc-1", outcome });
    });

    it("reports a skip and restores the previous sync mark", async () => {
      jest
        .spyOn(Logging, "findAll")
        .mockResolvedValue([
          auditRow(LoggingAction.ResultPushSkipped, { reason: "result_present" }),
        ]);
      const update = jest.fn();
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ ...affectedEncounter({ scoresSyncedAt: null }), update } as never);
      const path = await appliedList();

      const report = await service.report(path);

      expect(report[0]).toMatchObject({ outcome: "skipped", reason: "result_present" });
      expect(update).toHaveBeenCalledWith({ scoresSyncedAt: syncedAt });
    });

    it("reports a failed job and restores the previous sync mark", async () => {
      jest.spyOn(Logging, "findAll").mockResolvedValue([]);
      queue.getJob.mockResolvedValue({
        getState: jest.fn().mockResolvedValue("failed"),
        failedReason: "[GAME_NOT_ENTERED] Game 2 (HD2) of encounter 381 could not be entered",
      });
      const update = jest.fn();
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ ...affectedEncounter({ scoresSyncedAt: null }), update } as never);
      const path = await appliedList();

      const report = await service.report(path);

      expect(report[0]).toMatchObject({
        outcome: "failed",
        reason: expect.stringContaining("GAME_NOT_ENTERED"),
      });
      expect(update).toHaveBeenCalledWith({ scoresSyncedAt: syncedAt });
    });

    it("reports a job that has not finished yet as pending and changes nothing", async () => {
      jest.spyOn(Logging, "findAll").mockResolvedValue([]);
      queue.getJob.mockResolvedValue({ getState: jest.fn().mockResolvedValue("delayed") });
      const findByPk = jest.spyOn(EncounterCompetition, "findByPk");
      const path = await appliedList();

      const report = await service.report(path);

      expect(report[0]).toMatchObject({ outcome: "pending", reason: "delayed" });
      expect(findByPk).not.toHaveBeenCalled();
    });

    it("does not restore a sync mark that a later push already set", async () => {
      jest
        .spyOn(Logging, "findAll")
        .mockResolvedValue([
          auditRow(LoggingAction.ResultPushSkipped, { reason: "result_present" }),
        ]);
      const update = jest.fn();
      jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue({
        ...affectedEncounter({ scoresSyncedAt: new Date("2026-12-01T10:00:00Z") }),
        update,
      } as never);
      const path = await appliedList();

      await service.report(path);

      expect(update).not.toHaveBeenCalled();
    });

    it("reports a job that is gone without a record as finished when the encounter is synced", async () => {
      jest.spyOn(Logging, "findAll").mockResolvedValue([]);
      queue.getJob.mockResolvedValue(null);
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ ...affectedEncounter(), update: jest.fn() } as never);
      const path = await appliedList();

      const report = await service.report(path);

      expect(report[0]).toMatchObject({ outcome: "fresh" });
    });

    it("reports a job that is gone without a record as lost when the encounter is not synced", async () => {
      jest.spyOn(Logging, "findAll").mockResolvedValue([]);
      queue.getJob.mockResolvedValue(null);
      const update = jest.fn();
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue({ ...affectedEncounter({ scoresSyncedAt: null }), update } as never);
      const path = await appliedList();

      const report = await service.report(path);

      expect(report[0]).toMatchObject({ outcome: "lost" });
      expect(update).not.toHaveBeenCalled();
    });

    it("ignores encounters the apply step did not request", async () => {
      const findAll = jest.spyOn(Logging, "findAll");
      const path = await appliedList({
        requestedAt: undefined,
        request: "not requested: no longer marked as synced",
      });

      const report = await service.report(path);

      expect(report[0]).toMatchObject({ outcome: "not requested" });
      expect(findAll).not.toHaveBeenCalled();
    });

    it("uses the newest push record written after the request", async () => {
      const findAll = jest
        .spyOn(Logging, "findAll")
        .mockResolvedValue([auditRow(LoggingAction.ResultPushed, { mode: "completed" })]);
      const path = await appliedList();

      await service.report(path);

      const options = findAll.mock.calls[0][0] as any;
      expect(options.order).toEqual([["createdAt", "DESC"]]);
      expect(options.where.createdAt[Op.gte]).toEqual(new Date(requestedAt));
    });
  });
});
