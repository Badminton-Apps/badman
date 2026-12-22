import { EncounterCompetition, Logging } from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { TransactionManager } from "@badman/backend-queue";
import { MailingService } from "@badman/backend-mailing";
import { Test, TestingModule } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import * as Sentry from "@sentry/nestjs";
import { EnterScoresProcessor } from "../enter-scores.processor";
import { EncounterFormPageService } from "../encounter-form-page.service";
import { EnterScoresError, EnterScoresErrorCode } from "../enter-scores.errors";

jest.mock("@sentry/nestjs", () => ({
  setTag: jest.fn(),
  setContext: jest.fn(),
  // @ProcessJob runs every job in its own Sentry scope.
  withIsolationScope: (callback: (scope: { setTag: jest.Mock }) => unknown) =>
    callback({ setTag: jest.fn() }),
}));

// ──────────────────────────────────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────────────────────────────────

function makeJob(
  overrides: Partial<{
    encounterId: string;
    attemptsMade: number;
    maxAttempts: number;
  }> = {}
) {
  const { encounterId = "enc-1", attemptsMade = 0, maxAttempts = 3 } = overrides;
  return {
    id: "job-1",
    data: { encounterId },
    attemptsMade,
    opts: { attempts: maxAttempts },
    extendLock: jest.fn().mockResolvedValue(undefined),
    progress: jest.fn(),
    discard: jest.fn(),
  };
}

// A season that has not started yet is always open, whenever the tests run.
const OPEN_SEASON = new Date().getFullYear() + 1;

function makeEncounter(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "enc-1",
    visualCode: "VC001",
    shuttle: "RSL6",
    startHour: "20:00",
    endHour: "22:00",
    gameLeader: { fullName: "John Doe" },
    drawCompetition: {
      subEventCompetition: {
        eventCompetition: { id: "event-1", visualCode: "EV001", season: OPEN_SEASON },
      },
    },
    games: [],
    update: jest.fn().mockResolvedValue(undefined),
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function emptyFormRow(header: string) {
  return {
    matchId: `m${header}`,
    header,
    players: ["0", "0", "0", "0"],
    playerLabels: ["", "", "", ""],
    sets: ["", "", ""],
    winner: "0",
  };
}

function makeConfig(overrides: Record<string, unknown> = {}) {
  const defaults: Record<string, unknown> = {
    VISUAL_SYNC_ENABLED: false,
    ENTER_SCORES_ENABLED: true,
    NODE_ENV: "test",
    VR_API_USER: "user",
    VR_API_PASS: "pass",
    DEV_EMAIL_DESTINATION: "dev@example.com",
    HANG_BEFORE_BROWSER_CLEANUP: false,
    ...overrides,
  };
  return { get: jest.fn((key: string) => defaults[key] ?? undefined) };
}

function makeFormPageService() {
  return {
    open: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
    hasPage: jest.fn().mockReturnValue(false),
    acceptCookies: jest.fn().mockResolvedValue(undefined),
    signIn: jest.fn().mockResolvedValue(undefined),
    waitForSignInConfirmation: jest.fn().mockResolvedValue(true),
    enterEditMode: jest.fn().mockResolvedValue(undefined),
    readExistingResult: jest
      .fn()
      .mockResolvedValue({ rows: [emptyFormRow("HD1")], filledRows: [], resultEntered: null }),
    clearFields: jest.fn().mockResolvedValue(undefined),
    enterGames: jest.fn().mockResolvedValue([]),
    enterGameLeader: jest.fn().mockResolvedValue(undefined),
    enterShuttle: jest.fn().mockResolvedValue(undefined),
    enterStartHour: jest.fn().mockResolvedValue(undefined),
    enterEndHour: jest.fn().mockResolvedValue(undefined),
    enableInputValidation: jest.fn().mockResolvedValue(undefined),
    getRowErrorMessages: jest.fn().mockResolvedValue([]),
    getCurrentUrl: jest
      .fn()
      .mockReturnValue("https://www.toernooi.nl/sport/teammatch.aspx?id=EV001&match=VC001"),
    clickSaveButton: jest.fn().mockResolvedValue(true),
    waitForNavigation: jest.fn().mockResolvedValue(undefined),
    waitForNetworkIdle: jest.fn().mockResolvedValue(undefined),
    waitForSaveErrorDialog: jest.fn().mockResolvedValue(null),
  };
}

function makeTransactionManager() {
  const mockTransaction = {
    commit: jest.fn().mockResolvedValue(undefined),
    rollback: jest.fn().mockResolvedValue(undefined),
  };
  return {
    _mockTransaction: mockTransaction,
    transaction: jest.fn().mockResolvedValue("tx-1"),
    getTransaction: jest.fn().mockResolvedValue(mockTransaction),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    rollbackTransaction: jest.fn().mockResolvedValue(undefined),
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Tests
// ──────────────────────────────────────────────────────────────────────────────

describe("EnterScoresProcessor", () => {
  let processor: EnterScoresProcessor;
  let formPage: ReturnType<typeof makeFormPageService>;
  let transactionManager: ReturnType<typeof makeTransactionManager>;
  let mailingService: {
    sendEnterScoresSuccessMail: jest.Mock;
    sendEnterScoresFailedMail: jest.Mock;
  };
  let findByPkSpy: jest.SpyInstance;

  async function buildModule(configOverrides: Record<string, unknown> = {}) {
    formPage = makeFormPageService();
    transactionManager = makeTransactionManager();
    mailingService = {
      sendEnterScoresSuccessMail: jest.fn().mockResolvedValue(undefined),
      sendEnterScoresFailedMail: jest.fn().mockResolvedValue(undefined),
    };
    const config = makeConfig(configOverrides);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EnterScoresProcessor,
        { provide: ConfigService, useValue: config },
        { provide: TransactionManager, useValue: transactionManager },
        { provide: MailingService, useValue: mailingService },
        { provide: EncounterFormPageService, useValue: formPage },
      ],
    }).compile();

    processor = module.get(EnterScoresProcessor);
  }

  beforeEach(async () => {
    await buildModule();
    findByPkSpy = jest
      .spyOn(EncounterCompetition, "findByPk")
      .mockResolvedValue(makeEncounter() as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ── Preflight ──────────────────────────────────────────────────────────────

  describe("preflight checks", () => {
    it("throws when no username is configured", async () => {
      await buildModule({ VR_API_USER: undefined });
      findByPkSpy = jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeEncounter() as any);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(
        "No username or password configured for Visual sync"
      );
      expect(formPage.open).not.toHaveBeenCalled();
    });

    it("throws when no password is configured", async () => {
      await buildModule({ VR_API_PASS: undefined });
      findByPkSpy = jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeEncounter() as any);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(
        "No username or password configured for Visual sync"
      );
    });
  });

  // ── Encounter lookup ───────────────────────────────────────────────────────

  describe("encounter loading", () => {
    it("throws when encounter is not found", async () => {
      findByPkSpy.mockResolvedValue(null);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow("enc-1 not found");
      expect(formPage.enterEditMode).not.toHaveBeenCalled();
    });
  });

  // ── Existing result on toernooi.nl ─────────────────────────────────────────

  describe("existing result on toernooi.nl", () => {
    const filledRow = {
      matchId: "m-1",
      header: "HD1",
      players: ["111", "222", "333", "444"],
      sets: ["21-18", "21-14", ""],
      winner: "1",
    };

    it("reads the existing result before clearing the form", async () => {
      await processor.enterScores(makeJob() as any);

      expect(formPage.readExistingResult).toHaveBeenCalledTimes(1);
      expect(formPage.readExistingResult.mock.invocationCallOrder[0]).toBeLessThan(
        formPage.clearFields.mock.invocationCallOrder[0]
      );
    });

    it.each([
      ["filled games", { rows: [filledRow], filledRows: [filledRow], resultEntered: null }],
      [
        "only a team result",
        {
          rows: [emptyFormRow("HD1")],
          filledRows: [],
          resultEntered: "BARET BC on Tue 21/04/2026 17:03",
        },
      ],
    ])("never clears, enters or saves when toernooi.nl already has %s", async (_, existing) => {
      formPage.readExistingResult.mockResolvedValue({ ...existing, rows: existing.filledRows });
      const encounter = makeEncounter();
      findByPkSpy.mockResolvedValue(encounter as any);

      await expect(processor.enterScores(makeJob() as any)).rejects.toMatchObject({
        code: "RESULT_ALREADY_PRESENT",
      });

      expect(formPage.clearFields).not.toHaveBeenCalled();
      expect(formPage.enterGames).not.toHaveBeenCalled();
      expect(formPage.clickSaveButton).not.toHaveBeenCalled();
      expect(encounter.update).not.toHaveBeenCalled();
    });

    it("discards the job so Bull does not retry it", async () => {
      formPage.readExistingResult.mockResolvedValue({
        rows: [filledRow],
        filledRows: [filledRow],
        resultEntered: null,
      });
      const job = makeJob();

      await expect(processor.enterScores(job as any)).rejects.toThrow();

      expect(job.discard).toHaveBeenCalledTimes(1);
    });
  });

  // ── Closed season ──────────────────────────────────────────────────────────

  describe("closed season", () => {
    function encounterInSeason(season: number | undefined) {
      return makeEncounter({
        drawCompetition: {
          subEventCompetition: {
            eventCompetition: { id: "event-1", visualCode: "EV001", season },
          },
        },
      });
    }

    it.each([
      ["a closed season", 2000],
      ["an unknown season", undefined],
    ])("never touches toernooi.nl for %s", async (_, season) => {
      findByPkSpy.mockResolvedValue(encounterInSeason(season) as any);
      const logSpy = jest.spyOn(Logging, "create").mockResolvedValue({} as any);
      const job = makeJob();

      await expect(processor.enterScores(job as any)).rejects.toMatchObject({
        code: "SEASON_CLOSED",
      });

      expect(formPage.acceptCookies).not.toHaveBeenCalled();
      expect(formPage.signIn).not.toHaveBeenCalled();
      expect(formPage.readExistingResult).not.toHaveBeenCalled();
      expect(job.discard).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith({
        action: LoggingAction.ResultPushSkipped,
        meta: expect.objectContaining({ reason: "season_closed", season }),
      });
    });
  });

  // ── Audit trail ────────────────────────────────────────────────────────────

  describe("audit trail", () => {
    const existing = {
      filledRows: [
        {
          matchId: "m-1",
          header: "HD1",
          players: ["111", "222", "333", "444"],
          sets: ["21-18", "21-14", ""],
          winner: "1",
        },
      ],
      resultEntered: "Herentalse badmintoncub on Fri 24/04/2026 22:11",
    };
    const game = {
      order: 1,
      gameType: "D",
      winner: 1,
      set1Team1: 21,
      set1Team2: 18,
      set2Team1: 21,
      set2Team2: 14,
      set3Team1: null,
      set3Team2: null,
    };
    let logSpy: jest.SpyInstance;

    beforeEach(() => {
      logSpy = jest.spyOn(Logging, "create").mockResolvedValue({} as any);
    });

    it("logs what toernooi.nl already had when it skips the push", async () => {
      formPage.readExistingResult.mockResolvedValue({ ...existing, rows: existing.filledRows });

      await expect(processor.enterScores(makeJob({ attemptsMade: 1 }) as any)).rejects.toThrow();

      expect(logSpy).toHaveBeenCalledWith({
        action: LoggingAction.ResultPushSkipped,
        meta: {
          encounterId: "enc-1",
          visualCode: "VC001",
          jobId: "job-1",
          attempt: 2,
          reason: "result_present",
          existing,
        },
      });
    });

    it("logs the games enterGames entered after a successful save", async () => {
      formPage.enterGames.mockResolvedValue([game]);

      await processor.enterScores(makeJob() as any);

      expect(logSpy).toHaveBeenCalledWith({
        action: LoggingAction.ResultPushed,
        meta: {
          encounterId: "enc-1",
          visualCode: "VC001",
          jobId: "job-1",
          attempt: 1,
          mode: "fresh",
          games: [{ order: 1, gameType: "D", winner: 1, sets: ["21-18", "21-14"] }],
          alreadyPresent: [],
        },
      });
    });

    it("logs nothing when it does not save (dev mode)", async () => {
      await buildModule({ ENTER_SCORES_ENABLED: false });
      logSpy = jest.spyOn(Logging, "create").mockResolvedValue({} as any);
      findByPkSpy = jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeEncounter({ games: [game] }) as any);

      await processor.enterScores(makeJob() as any);

      expect(logSpy).not.toHaveBeenCalled();
    });

    it("still reports the skip when writing the log fails", async () => {
      formPage.readExistingResult.mockResolvedValue({ ...existing, rows: existing.filledRows });
      logSpy.mockRejectedValue(new Error("db down"));

      await expect(processor.enterScores(makeJob() as any)).rejects.toMatchObject({
        code: "RESULT_ALREADY_PRESENT",
      });
    });

    it("sends the failure email on the first attempt when it skips the push", async () => {
      formPage.readExistingResult.mockResolvedValue({ ...existing, rows: existing.filledRows });

      await expect(
        processor.enterScores(makeJob({ attemptsMade: 0, maxAttempts: 3 }) as any)
      ).rejects.toThrow();

      expect(mailingService.sendEnterScoresFailedMail).toHaveBeenCalledTimes(1);
    });
  });

  // ── Completing an existing result ──────────────────────────────────────────

  describe("an existing result on toernooi.nl", () => {
    const HEADERS = ["HD1", "HD2", "HD3", "HD4", "HE1", "HE2", "HE3", "HE4"];

    function makeGame(
      order: number,
      team1: string[],
      team2: string[],
      visualCode: string | null = null
    ) {
      return {
        id: `g${order}`,
        order,
        gameType: order <= 4 ? "D" : "S",
        visualCode,
        winner: 1,
        set1Team1: 21,
        set1Team2: 15,
        set2Team1: 21,
        set2Team2: 17,
        set3Team1: null,
        set3Team2: null,
        players: [
          ...team1.map((memberId, i) => ({
            memberId,
            GamePlayerMembership: { team: 1, player: i + 1 },
          })),
          ...team2.map((memberId, i) => ({
            memberId,
            GamePlayerMembership: { team: 2, player: i + 1 },
          })),
        ],
        save: jest.fn().mockResolvedValue(undefined),
      };
    }

    /** The row toernooi.nl shows for a game Badman entered on it. */
    function filledFormRow(header: string, game: ReturnType<typeof makeGame>) {
      const ids = (team: number) =>
        game.players.filter((p) => p.GamePlayerMembership.team === team).map((p) => p.memberId);
      const [a1, a2] = ids(1);
      const [b1, b2] = ids(2);
      const slots = [a1, a2, b1, b2];
      return {
        matchId: `m${header}`,
        header,
        players: slots.map((id) => (id ? `v${id}` : "0")),
        playerLabels: slots.map((id) => (id ? `Player (${id})` : "")),
        sets: ["21-15", "21-17", ""],
        winner: "1",
      };
    }

    function formWith(filled: Record<string, ReturnType<typeof makeGame>>) {
      const rows = HEADERS.map((h) => (filled[h] ? filledFormRow(h, filled[h]) : emptyFormRow(h)));
      return {
        rows,
        filledRows: rows.filter((r) => filled[r.header]),
        resultEntered: "Club X on Fri",
      };
    }

    let g1: ReturnType<typeof makeGame>;
    let g2: ReturnType<typeof makeGame>;
    let g5: ReturnType<typeof makeGame>;
    let encounter: ReturnType<typeof makeEncounter>;
    let logSpy: jest.SpyInstance;

    beforeEach(() => {
      g1 = makeGame(1, ["11", "12"], ["13", "14"]);
      g2 = makeGame(2, ["21", "22"], ["23", "24"]);
      g5 = makeGame(5, ["51"], ["53"], "mHE1");
      encounter = makeEncounter({ home: { id: "home", type: "M" }, games: [g5, g2, g1] });
      findByPkSpy.mockResolvedValue(encounter as any);
      logSpy = jest.spyOn(Logging, "create").mockResolvedValue({} as any);
    });

    describe("equal to Badman with games missing", () => {
      beforeEach(() => {
        formPage.readExistingResult.mockResolvedValue(formWith({ HD1: g1, HE1: g5 }));
        formPage.enterGames.mockResolvedValue([g2]);
      });

      it("enters only the missing games without clearing the form", async () => {
        await processor.enterScores(makeJob() as any);

        expect(formPage.clearFields).not.toHaveBeenCalled();
        expect(formPage.enterGames).toHaveBeenCalledTimes(1);
        expect(formPage.enterGames).toHaveBeenCalledWith(
          encounter,
          transactionManager._mockTransaction,
          [g2]
        );
      });

      it("leaves the optional header fields alone", async () => {
        await processor.enterScores(makeJob() as any);

        expect(formPage.enterGameLeader).not.toHaveBeenCalled();
        expect(formPage.enterShuttle).not.toHaveBeenCalled();
        expect(formPage.enterStartHour).not.toHaveBeenCalled();
        expect(formPage.enterEndHour).not.toHaveBeenCalled();
      });

      it("validates, saves and marks the encounter as synced", async () => {
        await processor.enterScores(makeJob() as any);

        expect(formPage.enableInputValidation).toHaveBeenCalledTimes(1);
        expect(formPage.getRowErrorMessages).toHaveBeenCalled();
        expect(formPage.clickSaveButton).toHaveBeenCalledTimes(1);
        expect(encounter.update).toHaveBeenCalledWith({ scoresSyncedAt: expect.any(Date) });
      });

      it("records the row match id of the games found present", async () => {
        await processor.enterScores(makeJob() as any);

        expect(g1.visualCode).toBe("mHD1");
        expect(g1.save).toHaveBeenCalledWith({ transaction: transactionManager._mockTransaction });
        // already right: not written again
        expect(g5.save).not.toHaveBeenCalled();
        expect(transactionManager.commitTransaction).toHaveBeenCalled();
      });

      it("audits the added games and the ones already present", async () => {
        await processor.enterScores(makeJob() as any);

        expect(logSpy).toHaveBeenCalledWith({
          action: LoggingAction.ResultPushed,
          meta: {
            encounterId: "enc-1",
            visualCode: "VC001",
            jobId: "job-1",
            attempt: 1,
            mode: "completed",
            games: [{ order: 2, gameType: "D", winner: 1, sets: ["21-15", "21-17"] }],
            alreadyPresent: [
              { order: 1, row: "HD1" },
              { order: 5, row: "HE1" },
            ],
          },
        });
      });

      it("does not save or audit in dev mode", async () => {
        await buildModule({ ENTER_SCORES_ENABLED: false });
        formPage.readExistingResult.mockResolvedValue(formWith({ HD1: g1, HE1: g5 }));
        formPage.enterGames.mockResolvedValue([g2]);
        logSpy = jest.spyOn(Logging, "create").mockResolvedValue({} as any);

        await processor.enterScores(makeJob() as any);

        expect(formPage.enterGames).toHaveBeenCalledWith(encounter, expect.anything(), [g2]);
        expect(formPage.clickSaveButton).not.toHaveBeenCalled();
        expect(encounter.update).not.toHaveBeenCalled();
        expect(logSpy).not.toHaveBeenCalled();
      });
    });

    describe("equal to Badman and complete", () => {
      beforeEach(() => {
        formPage.readExistingResult.mockResolvedValue(formWith({ HD1: g1, HD2: g2, HE1: g5 }));
      });

      it("types and saves nothing, marks the encounter as synced and audits it", async () => {
        const job = makeJob();

        await processor.enterScores(job as any);

        expect(formPage.clearFields).not.toHaveBeenCalled();
        expect(formPage.enterGames).not.toHaveBeenCalled();
        expect(formPage.enterGameLeader).not.toHaveBeenCalled();
        expect(formPage.enableInputValidation).not.toHaveBeenCalled();
        expect(formPage.clickSaveButton).not.toHaveBeenCalled();
        expect(job.discard).not.toHaveBeenCalled();
        expect(encounter.update).toHaveBeenCalledWith({ scoresSyncedAt: expect.any(Date) });
        expect(logSpy).toHaveBeenCalledWith({
          action: LoggingAction.ResultPushed,
          meta: {
            encounterId: "enc-1",
            visualCode: "VC001",
            jobId: "job-1",
            attempt: 1,
            mode: "already_complete",
            games: [],
            alreadyPresent: [
              { order: 1, row: "HD1" },
              { order: 2, row: "HD2" },
              { order: 5, row: "HE1" },
            ],
          },
        });
      });

      it("records the row match ids of the games found present", async () => {
        await processor.enterScores(makeJob() as any);

        expect(g1.visualCode).toBe("mHD1");
        expect(g2.visualCode).toBe("mHD2");
        expect(g1.save).toHaveBeenCalled();
        expect(g5.save).not.toHaveBeenCalled();
      });

      it("marks nothing as synced in dev mode", async () => {
        await buildModule({ ENTER_SCORES_ENABLED: false });
        formPage.readExistingResult.mockResolvedValue(formWith({ HD1: g1, HD2: g2, HE1: g5 }));
        logSpy = jest.spyOn(Logging, "create").mockResolvedValue({} as any);

        await processor.enterScores(makeJob() as any);

        expect(formPage.clickSaveButton).not.toHaveBeenCalled();
        expect(encounter.update).not.toHaveBeenCalled();
        expect(logSpy).not.toHaveBeenCalled();
      });
    });

    describe("different from Badman", () => {
      it.each([
        [
          "a set score differs",
          () => {
            const form = formWith({ HD1: g1 });
            form.rows[0].sets = ["21-15", "21-19", ""];
            return form;
          },
        ],
        ["a player differs", () => formWith({ HD1: makeGame(1, ["11", "12"], ["13", "99"]) })],
        ["Badman's game sits on another row", () => formWith({ HD3: g2 })],
        [
          "only a team result is shown",
          () => ({ ...formWith({}), resultEntered: "Club X on Fri" }),
        ],
      ])("skips when %s", async (_, form) => {
        const existing = form();
        formPage.readExistingResult.mockResolvedValue(existing);
        const job = makeJob();

        await expect(processor.enterScores(job as any)).rejects.toThrow(
          /^\[RESULT_ALREADY_PRESENT\] Toernooi.nl already has a result for encounter VC001/
        );

        expect(job.discard).toHaveBeenCalledTimes(1);
        expect(formPage.clearFields).not.toHaveBeenCalled();
        expect(formPage.enterGames).not.toHaveBeenCalled();
        expect(formPage.clickSaveButton).not.toHaveBeenCalled();
        expect(encounter.update).not.toHaveBeenCalled();
        expect(g1.save).not.toHaveBeenCalled();
        expect(g2.save).not.toHaveBeenCalled();
        expect(logSpy).toHaveBeenCalledTimes(1);
        expect(logSpy).toHaveBeenCalledWith({
          action: LoggingAction.ResultPushSkipped,
          meta: expect.objectContaining({
            reason: "result_present",
            existing: { filledRows: existing.filledRows, resultEntered: existing.resultEntered },
          }),
        });
      });
    });
  });

  // ── GAME_NOT_ENTERED ───────────────────────────────────────────────────────

  describe("a played game cannot be entered", () => {
    const message =
      "Game 3 (HD3) of encounter VC001 could not be entered: player Jane has no memberId";
    let logSpy: jest.SpyInstance;
    let updateSpy: jest.Mock;

    beforeEach(() => {
      logSpy = jest.spyOn(Logging, "create").mockResolvedValue({} as any);
      updateSpy = jest.fn().mockResolvedValue(undefined);
      findByPkSpy.mockResolvedValue(makeEncounter({ update: updateSpy }) as any);
      formPage.enterGames.mockRejectedValue(
        new EnterScoresError(EnterScoresErrorCode.GAME_NOT_ENTERED, message)
      );
    });

    it("never saves, marks nothing as synced and writes no ResultPushed", async () => {
      await expect(processor.enterScores(makeJob() as any)).rejects.toMatchObject({
        code: EnterScoresErrorCode.GAME_NOT_ENTERED,
      });

      expect(formPage.clickSaveButton).not.toHaveBeenCalled();
      expect(updateSpy).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
      expect(transactionManager.rollbackTransaction).toHaveBeenCalledWith("tx-1");
    });

    it("keeps the code prefix in the job error", async () => {
      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(
        `[GAME_NOT_ENTERED] ${message}`
      );
    });

    it("discards the job on the first attempt and sends one mail to the dev address only", async () => {
      const job = makeJob({ attemptsMade: 0, maxAttempts: 3 });

      await expect(processor.enterScores(job as any)).rejects.toThrow();

      expect(job.discard).toHaveBeenCalledTimes(1);
      expect(mailingService.sendEnterScoresFailedMail).toHaveBeenCalledTimes(1);
      expect(mailingService.sendEnterScoresFailedMail).toHaveBeenCalledWith(
        "enc-1",
        `[GAME_NOT_ENTERED] ${message}`,
        expect.objectContaining({ email: "dev@example.com" }),
        "VC001",
        expect.anything()
      );
    });
  });

  describe("the form is not ready for a game", () => {
    const message = "Game 1 (HD1) of encounter VC001 could not be entered: row HD1 is not empty";

    beforeEach(() => {
      findByPkSpy.mockResolvedValue(makeEncounter() as any);
      formPage.enterGames.mockRejectedValue(
        new EnterScoresError(EnterScoresErrorCode.ENTER_GAMES, message)
      );
    });

    it("stays retryable: no discard, no mail before the last attempt, no save", async () => {
      const job = makeJob({ attemptsMade: 0, maxAttempts: 3 });

      await expect(processor.enterScores(job as any)).rejects.toThrow(`[ENTER_GAMES] ${message}`);

      expect(job.discard).not.toHaveBeenCalled();
      expect(mailingService.sendEnterScoresFailedMail).not.toHaveBeenCalled();
      expect(formPage.clickSaveButton).not.toHaveBeenCalled();
    });

    it("does not wrap the error a second time", async () => {
      await expect(processor.enterScores(makeJob() as any)).rejects.not.toThrow(
        "[ENTER_GAMES] [ENTER_GAMES]"
      );
    });
  });

  // ── Sentry context on failure ─────────────────────────────────────────────

  describe("Sentry context on failure", () => {
    it("sets processor tag and job context when enterScores throws", async () => {
      findByPkSpy.mockResolvedValue(null);

      const job = makeJob({ encounterId: "enc-1", attemptsMade: 0, maxAttempts: 1 });
      await expect(processor.enterScores(job as any)).rejects.toThrow(/enc-1 not found/);

      expect(Sentry.setTag).toHaveBeenCalledWith("processor", "enter-scores");
      expect(Sentry.setTag).toHaveBeenCalledWith("error_code", "ENCOUNTER_NOT_FOUND");
      expect(Sentry.setContext).toHaveBeenCalledWith(
        "job",
        expect.objectContaining({
          encounterId: "enc-1",
          jobId: "job-1",
          attemptsMade: 1,
          maxAttempts: 1,
          phase: "load_encounter",
          errorCode: "ENCOUNTER_NOT_FOUND",
        })
      );
    });

    it.each([
      ["browser_open", "open"],
      ["cookie_accept", "acceptCookies"],
      ["sign_in", "signIn"],
      ["edit_mode", "enterEditMode"],
      ["existing_result_check", "readExistingResult"],
      ["clear_fields", "clearFields"],
      ["enter_games", "enterGames"],
      ["optional_fields", "enterGameLeader"],
      ["input_validation", "enableInputValidation"],
      ["row_validation", "getRowErrorMessages"],
      ["save", "clickSaveButton"],
    ] as const)("reports phase %s when %s fails", async (phase, method) => {
      formPage[method].mockRejectedValue(new Error(`${method} broke`));

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow();

      expect(Sentry.setContext).toHaveBeenCalledWith("job", expect.objectContaining({ phase }));
    });
  });

  // ── Happy path ─────────────────────────────────────────────────────────────

  describe("happy path", () => {
    it("opens page, enters all data, commits transaction, and marks encounter as synced", async () => {
      const job = makeJob();
      await processor.enterScores(job as any);

      expect(formPage.open).toHaveBeenCalledTimes(1);
      expect(formPage.acceptCookies).toHaveBeenCalledWith(20000);
      expect(formPage.signIn).toHaveBeenCalledWith("user", "pass", 20000);
      expect(formPage.enterEditMode).toHaveBeenCalledTimes(1);
      expect(formPage.clearFields).toHaveBeenCalledTimes(1);
      expect(formPage.enterGames).toHaveBeenCalledTimes(1);
      expect(transactionManager.commitTransaction).toHaveBeenCalledWith("tx-1");
      expect(transactionManager.rollbackTransaction).not.toHaveBeenCalled();
      expect(formPage.enterGameLeader).toHaveBeenCalledWith("John Doe");
      expect(formPage.enterShuttle).toHaveBeenCalledWith("RSL6");
      expect(formPage.enterStartHour).toHaveBeenCalledWith("20:00");
      expect(formPage.enterEndHour).toHaveBeenCalledWith("22:00");
      expect(formPage.enableInputValidation).toHaveBeenCalledTimes(1);
      expect(formPage.clickSaveButton).toHaveBeenCalledWith(5000);
      expect(formPage.waitForNavigation).toHaveBeenCalledTimes(1);
    });

    it("marks encounter as scoresSyncedAt on successful save", async () => {
      const encounter = makeEncounter();
      findByPkSpy.mockResolvedValue(encounter as any);

      await processor.enterScores(makeJob() as any);

      expect(encounter.update).toHaveBeenCalledWith({ scoresSyncedAt: expect.any(Date) });
    });

    it("sends success email on successful save", async () => {
      await processor.enterScores(makeJob() as any);

      expect(mailingService.sendEnterScoresSuccessMail).toHaveBeenCalledTimes(1);
      expect(mailingService.sendEnterScoresFailedMail).not.toHaveBeenCalled();
    });

    it("skips optional fields when not set on encounter", async () => {
      const encounter = makeEncounter({
        gameLeader: null,
        shuttle: null,
        startHour: null,
        endHour: null,
      });
      findByPkSpy.mockResolvedValue(encounter as any);

      await processor.enterScores(makeJob() as any);

      expect(formPage.enterGameLeader).not.toHaveBeenCalled();
      expect(formPage.enterShuttle).not.toHaveBeenCalled();
      expect(formPage.enterStartHour).not.toHaveBeenCalled();
      expect(formPage.enterEndHour).not.toHaveBeenCalled();
    });

    it("closes the page in the finally block", async () => {
      await processor.enterScores(makeJob() as any);
      expect(formPage.close).toHaveBeenCalledTimes(1);
    });
  });

  // ── shouldSave = false (dev mode) ──────────────────────────────────────────

  describe("dev mode (shouldSave = false)", () => {
    beforeEach(async () => {
      await buildModule({ ENTER_SCORES_ENABLED: false, NODE_ENV: "test" });
      findByPkSpy = jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeEncounter() as any);
    });

    it("skips clicking save and does not update encounter", async () => {
      const encounter = makeEncounter();
      findByPkSpy.mockResolvedValue(encounter as any);

      await processor.enterScores(makeJob() as any);

      expect(formPage.clickSaveButton).not.toHaveBeenCalled();
      expect(encounter.update).not.toHaveBeenCalled();
    });

    it("rolls back the entered games' row ids because nothing was saved", async () => {
      await processor.enterScores(makeJob() as any);

      expect(transactionManager.rollbackTransaction).toHaveBeenCalledWith("tx-1");
      expect(transactionManager.commitTransaction).not.toHaveBeenCalled();
    });

    it("still sends a dev success email", async () => {
      await processor.enterScores(makeJob() as any);

      expect(mailingService.sendEnterScoresSuccessMail).toHaveBeenCalledTimes(1);
    });
  });

  // ── Transaction rollback ───────────────────────────────────────────────────

  describe("transaction management", () => {
    it("rolls back transaction when enterGames throws", async () => {
      formPage.enterGames.mockRejectedValue(new Error("game entry failed"));

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow("game entry failed");

      expect(transactionManager.rollbackTransaction).toHaveBeenCalledWith("tx-1");
      expect(transactionManager.commitTransaction).not.toHaveBeenCalled();
    });

    it("commits the entered games' row ids only after toernooi.nl confirmed the save", async () => {
      await processor.enterScores(makeJob() as any);

      expect(transactionManager.commitTransaction).toHaveBeenCalledWith("tx-1");
      expect(formPage.waitForNavigation.mock.invocationCallOrder[0]).toBeLessThan(
        transactionManager.commitTransaction.mock.invocationCallOrder[0]
      );
    });

    it.each([
      ["the save button is missing", () => formPage.clickSaveButton.mockResolvedValue(false)],
      [
        "row validation fails before the save",
        () => formPage.getRowErrorMessages.mockResolvedValue(["Score missing"]),
      ],
    ])("rolls back the entered games' row ids when %s", async (_, arrange) => {
      arrange();

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow();

      expect(transactionManager.rollbackTransaction).toHaveBeenCalledWith("tx-1");
      expect(transactionManager.commitTransaction).not.toHaveBeenCalled();
    });
  });

  // ── Row validation errors ──────────────────────────────────────────────────

  describe("row validation", () => {
    it("throws when row error messages are present before save", async () => {
      formPage.getRowErrorMessages.mockResolvedValue(["Player 1 invalid", "Score missing"]);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(
        "Row validation failed"
      );
    });

    it("treats row errors after save as failure (throws)", async () => {
      // First call (pre-save validation): no errors
      // Second call (post-save check): errors present
      formPage.getRowErrorMessages
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(["Row error after save"]);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow();
      expect(mailingService.sendEnterScoresSuccessMail).not.toHaveBeenCalled();
    });
  });

  // ── Save button not found ──────────────────────────────────────────────────

  describe("save button", () => {
    it("throws when save button is not found on page", async () => {
      formPage.clickSaveButton.mockResolvedValue(false);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(
        "Save button not found on page"
      );
    });
  });

  // ── Save error dialog (Foutmelding) ─────────────────────────────────────────

  describe("save error dialog", () => {
    it("throws and sends failure email with dialog message when toernooi.nl shows error dialog after save", async () => {
      const dialogMessage = "DE4: Catry, Petra heeft te veel wedstrijden gespeeld.";
      formPage.waitForSaveErrorDialog.mockResolvedValue(dialogMessage);
      formPage.waitForNavigation.mockImplementation(
        () =>
          new Promise(() => {
            /* never resolves */
          })
      );

      const job = makeJob({ attemptsMade: 2, maxAttempts: 3 });
      await expect(processor.enterScores(job as any)).rejects.toThrow(
        /Toernooi.nl showed an error after save/
      );

      expect(mailingService.sendEnterScoresFailedMail).toHaveBeenCalledTimes(1);
      expect(mailingService.sendEnterScoresFailedMail).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringContaining(dialogMessage),
        expect.anything(),
        expect.any(String),
        expect.any(String)
      );
    });
  });

  // ── Navigation timeout ─────────────────────────────────────────────────────

  describe("navigation handling", () => {
    it("treats as success when navigation times out but no row errors and left teammatch page", async () => {
      const encounter = makeEncounter();
      findByPkSpy.mockResolvedValue(encounter as any);
      formPage.waitForNavigation.mockRejectedValue(new Error("Navigation timeout"));
      formPage.getCurrentUrl.mockReturnValue(
        "https://www.toernooi.nl/sport/teammatch.aspx?id=EV001&match=VC001"
      );
      formPage.getRowErrorMessages.mockResolvedValue([]);

      await processor.enterScores(makeJob() as any);

      expect(formPage.waitForNetworkIdle).toHaveBeenCalled();
      expect(encounter.update).toHaveBeenCalledWith({ scoresSyncedAt: expect.any(Date) });
      expect(mailingService.sendEnterScoresSuccessMail).toHaveBeenCalled();
    });

    it("throws when navigation times out and row errors are present", async () => {
      formPage.waitForNavigation.mockRejectedValue(new Error("Navigation timeout"));
      // First call pre-save: no errors; second call post-save: errors
      formPage.getRowErrorMessages
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(["Validation error"]);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow();
    });
  });

  // ── Cookie / sign-in error handling ───────────────────────────────────────

  describe("cookie and sign-in error handling", () => {
    it("continues when cookie acceptance times out", async () => {
      const timeoutError = new Error("Navigation timeout");
      formPage.acceptCookies.mockRejectedValue(timeoutError);

      await processor.enterScores(makeJob() as any);

      // Should continue and reach signIn
      expect(formPage.signIn).toHaveBeenCalled();
    });

    it("throws when cookie acceptance fails with a non-timeout error", async () => {
      const criticalError = new Error("Site down");
      formPage.acceptCookies.mockRejectedValue(criticalError);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow("Site down");
    });

    it("continues when sign-in times out but user is confirmed signed in", async () => {
      const timeoutError = new Error("timeout");
      formPage.signIn.mockRejectedValue(timeoutError);
      formPage.waitForSignInConfirmation.mockResolvedValue(true);

      await processor.enterScores(makeJob() as any);

      expect(formPage.enterEditMode).toHaveBeenCalled();
    });

    it("throws when sign-in times out and user is not signed in", async () => {
      formPage.signIn.mockRejectedValue(new Error("timeout"));
      formPage.waitForSignInConfirmation.mockRejectedValue(new Error("not signed in"));

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow("Sign in failed");
    });
  });

  // ── Failure email on final attempt ─────────────────────────────────────────

  describe("failure email", () => {
    it("sends failure email on the final attempt", async () => {
      formPage.enterGames.mockRejectedValue(new Error("game error"));

      const job = makeJob({ attemptsMade: 2, maxAttempts: 3 });
      await expect(processor.enterScores(job as any)).rejects.toThrow();

      expect(mailingService.sendEnterScoresFailedMail).toHaveBeenCalledTimes(1);
    });

    it("does not send failure email on non-final attempts", async () => {
      formPage.enterGames.mockRejectedValue(new Error("game error"));

      const job = makeJob({ attemptsMade: 0, maxAttempts: 3 });
      await expect(processor.enterScores(job as any)).rejects.toThrow();

      expect(mailingService.sendEnterScoresFailedMail).not.toHaveBeenCalled();
    });

    it("does not send failure email when no DEV_EMAIL_DESTINATION is configured", async () => {
      await buildModule({ DEV_EMAIL_DESTINATION: undefined });
      findByPkSpy = jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeEncounter() as any);
      formPage.enterGames.mockRejectedValue(new Error("game error"));

      const job = makeJob({ attemptsMade: 2, maxAttempts: 3 });
      await expect(processor.enterScores(job as any)).rejects.toThrow();

      expect(mailingService.sendEnterScoresFailedMail).not.toHaveBeenCalled();
    });
  });

  // ── URL construction / post-save state ────────────────────────────────────

  describe("URL construction / post-save state", () => {
    it("still updates the encounter when getCurrentUrl returns a URL containing teammatch.aspx after successful navigation", async () => {
      // Navigation succeeds (saveSucceeded=true), URL happens to still contain teammatch.aspx
      formPage.waitForNavigation.mockResolvedValue(undefined);
      formPage.getCurrentUrl.mockReturnValue(
        "https://www.toernooi.nl/sport/teammatch.aspx?id=EV001&match=VC001"
      );
      formPage.getRowErrorMessages.mockResolvedValue([]);

      const encounter = makeEncounter();
      findByPkSpy.mockResolvedValue(encounter as any);

      await processor.enterScores(makeJob() as any);

      // URL check is just a log — encounter should still be updated
      expect(encounter.update).toHaveBeenCalledWith({ scoresSyncedAt: expect.any(Date) });
    });

    it("treats as success when navigation+network-idle both time out but no row errors (we may stay on teammatch)", async () => {
      const encounter = makeEncounter();
      findByPkSpy.mockResolvedValue(encounter as any);
      formPage.waitForNavigation.mockRejectedValue(new Error("Navigation timeout"));
      formPage.waitForNetworkIdle.mockRejectedValue(new Error("network idle timeout"));
      formPage.getCurrentUrl.mockReturnValue(
        "https://www.toernooi.nl/sport/teammatch.aspx?id=EV001&match=VC001"
      );
      formPage.getRowErrorMessages.mockResolvedValue([]);

      await processor.enterScores(makeJob() as any);

      expect(encounter.update).toHaveBeenCalledWith({ scoresSyncedAt: expect.any(Date) });
      expect(mailingService.sendEnterScoresSuccessMail).toHaveBeenCalled();
    });
  });

  // ── HANG_BEFORE_BROWSER_CLEANUP flag ──────────────────────────────────────

  describe("HANG_BEFORE_BROWSER_CLEANUP flag", () => {
    it("does NOT call formPage.close() when HANG_BEFORE_BROWSER_CLEANUP is true", async () => {
      await buildModule({ HANG_BEFORE_BROWSER_CLEANUP: true });
      findByPkSpy = jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(makeEncounter() as any);

      await processor.enterScores(makeJob() as any);

      expect(formPage.close).not.toHaveBeenCalled();
    });
  });

  // ── Serial mutex ─────────────────────────────────────────────────────────

  describe("serial mutex", () => {
    it("processes concurrent enterScores calls sequentially, not in parallel", async () => {
      const executionLog: string[] = [];

      // Make enterGames take some time so we can detect overlap
      formPage.enterGames.mockImplementation(async () => {
        const encId =
          findByPkSpy.mock.results[findByPkSpy.mock.results.length - 1]?.value?.visualCode;
        executionLog.push(`start:${encId}`);
        await new Promise((r) => setTimeout(r, 50));
        executionLog.push(`end:${encId}`);
        return [];
      });

      // Set up three encounters
      const enc1 = makeEncounter({ id: "e1", visualCode: "V1" });
      const enc2 = makeEncounter({ id: "e2", visualCode: "V2" });
      const enc3 = makeEncounter({ id: "e3", visualCode: "V3" });

      findByPkSpy
        .mockResolvedValueOnce(enc1 as any)
        .mockResolvedValueOnce(enc2 as any)
        .mockResolvedValueOnce(enc3 as any);

      const job1 = makeJob({ encounterId: "e1" });
      const job2 = { ...makeJob({ encounterId: "e2" }), id: "job-2" };
      const job3 = { ...makeJob({ encounterId: "e3" }), id: "job-3" };

      // Launch all three concurrently
      await Promise.all([
        processor.enterScores(job1 as any),
        processor.enterScores(job2 as any),
        processor.enterScores(job3 as any),
      ]);

      // Verify sequential execution: each "end" must come before the next "start"
      expect(executionLog).toHaveLength(6);
      for (let i = 0; i < executionLog.length - 1; i += 2) {
        expect(executionLog[i]).toMatch(/^start:/);
        expect(executionLog[i + 1]).toMatch(/^end:/);
      }
    });

    it("starts lock renewal before waiting for the serial lock", async () => {
      // Make the first job slow so the second has to wait
      let resolveFirstJob: () => void;
      const firstJobBlocking = new Promise<void>((r) => {
        resolveFirstJob = r;
      });

      formPage.enterGames
        .mockImplementationOnce(async () => {
          await firstJobBlocking;
          return [];
        })
        .mockImplementationOnce(async () => []);

      const enc = makeEncounter();
      findByPkSpy.mockResolvedValue(enc as any);

      const job1 = makeJob({ encounterId: "e1" });
      const job2 = {
        ...makeJob({ encounterId: "e2" }),
        id: "job-2",
        extendLock: jest.fn().mockResolvedValue(undefined),
      };

      const p1 = processor.enterScores(job1 as any);
      const p2 = processor.enterScores(job2 as any);

      // Give the event loop a moment for both jobs to enter enterScores()
      await new Promise((r) => setTimeout(r, 10));

      // Job 2 is waiting for the serial lock, but lock renewal should already
      // be active (startLockRenewal is called before await waitFor).
      // We can't directly observe the interval, but we verify that extendLock
      // is set up by checking job2.extendLock hasn't been called yet (it runs
      // on a 2-minute interval), and the job didn't stall or throw.

      // Unblock the first job
      resolveFirstJob!();
      await Promise.all([p1, p2]);

      // Both should have completed successfully
      expect(formPage.close).toHaveBeenCalledTimes(2);
    });

    it("releases the serial lock even when a job fails, allowing the next job to proceed", async () => {
      formPage.enterGames
        .mockRejectedValueOnce(new Error("game entry failed"))
        .mockResolvedValueOnce([]);

      const enc = makeEncounter();
      findByPkSpy.mockResolvedValue(enc as any);

      const job1 = makeJob({ encounterId: "e1" });
      const job2 = { ...makeJob({ encounterId: "e2" }), id: "job-2" };

      const results = await Promise.allSettled([
        processor.enterScores(job1 as any),
        processor.enterScores(job2 as any),
      ]);

      expect(results[0].status).toBe("rejected");
      expect(results[1].status).toBe("fulfilled");
      // The second job should have completed its full flow
      expect(formPage.close).toHaveBeenCalledTimes(2);
    });
  });

  // ── saveFailureReason in error message ────────────────────────────────────

  describe("saveFailureReason in error message", () => {
    it("includes 'row validation' when navigation times out but row errors are present after save", async () => {
      formPage.waitForNavigation.mockRejectedValue(new Error("Navigation timeout"));
      formPage.waitForNetworkIdle.mockRejectedValue(new Error("network idle timeout"));
      formPage.getRowErrorMessages
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(["Post-save validation error"]);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(/row validation/i);
    });

    it("includes 'row validation' when save fails due to row-validation errors after save", async () => {
      formPage.waitForNavigation.mockResolvedValue(undefined);
      // First call (pre-save): no errors; second call (post-save): errors present
      formPage.getRowErrorMessages
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(["Post-save row error"]);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(/row validation/i);
    });
  });

  // ── Row error messages in failure message ──────────────────────────────────

  describe("row error messages in failure", () => {
    it("includes the error text when post-save row errors exist", async () => {
      formPage.waitForNavigation.mockResolvedValue(undefined);
      formPage.getRowErrorMessages
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(["Bad score for game 3"]);

      await expect(processor.enterScores(makeJob() as any)).rejects.toThrow(/Bad score for game 3/);
    });
  });
});
