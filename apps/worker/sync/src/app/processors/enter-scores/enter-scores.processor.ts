import {
  EncounterCompetition,
  Game,
  Player,
  DrawCompetition,
  SubEventCompetition,
  EventCompetition,
  Assembly,
  Team,
  Logging,
} from "@badman/backend-database";
import { SyncQueue, Sync, TransactionManager, ProcessJob } from "@badman/backend-queue";
import { MailingService } from "@badman/backend-mailing";
import { Processor } from "@nestjs/bull";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Job } from "bull";
import { ConfigType, LoggingAction, SubEventTypeEnum } from "@badman/utils";
import * as Sentry from "@sentry/nestjs";
import { ToernooiUnreachableError } from "@badman/backend-pupeteer";
import { startLockRenewal } from "../../utils";
import { EnterScoresError, EnterScoresErrorCode, EnterScoresPhase } from "./enter-scores.errors";
import { EncounterFormPageService } from "./encounter-form-page.service";
import { enterScoresPreflight, isFinalAttempt, isSeasonOpen } from "./guards";
import {
  classifyExistingResult,
  ExistingResultClassification,
  playedGames,
  PresentGame,
} from "./pupeteer";

type PushMode = "fresh" | "completed" | "already_complete";

@Processor({
  name: SyncQueue,
})
export class EnterScoresProcessor {
  private readonly logger = new Logger(EnterScoresProcessor.name);
  private readonly _username?: string;
  private readonly _password?: string;
  private _currentPhase: EnterScoresPhase = "preflight";

  /**
   * Serialize EnterScores execution.  Bull's per-name `concurrency` does NOT
   * prevent concurrent runs: each `queue.process()` call adds a worker slot
   * that can pick up ANY job type.  With ~30 named processors on SyncQueue,
   * up to 30 EnterScores jobs could run in parallel — breaking the singleton
   * EncounterFormPageService.  This promise chain ensures at most one runs.
   */
  private _serialQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly configService: ConfigService<ConfigType>,
    private readonly _transactionManager: TransactionManager,
    private readonly mailingService: MailingService,
    private readonly formPage: EncounterFormPageService
  ) {
    this._username = configService.get("VR_API_USER");
    this._password = configService.get("VR_API_PASS");
    this.logger.debug("Enter scores processor initialized");
  }

  private constructToernooiUrl(encounter: EncounterCompetition | null): string | undefined {
    if (!encounter) return undefined;

    const matchId = encounter.visualCode;
    const eventId = encounter.drawCompetition?.subEventCompetition?.eventCompetition?.visualCode;

    if (!matchId || !eventId) return undefined;

    return `https://www.toernooi.nl/sport/teammatch.aspx?id=${eventId}&match=${matchId}`;
  }

  private isTimeoutError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    return (
      error.message.includes("timeout") ||
      error.message.includes("Navigation timeout") ||
      error.name === "TimeoutError"
    );
  }

  /** Wrap known page/frame lifecycle errors so they're reported with BROWSER_PAGE and retried. */
  private normalizePageError(error: unknown): unknown {
    if (error instanceof EnterScoresError) return error;
    const msg = error instanceof Error ? error.message : String(error);
    if (
      msg.includes("frame was detached") ||
      msg.includes("Target closed") ||
      msg.includes("detached Frame") ||
      msg.includes("ProtocolError") ||
      msg.includes("timed out. Increase the 'protocolTimeout'")
    ) {
      return new EnterScoresError(EnterScoresErrorCode.BROWSER_PAGE, msg, { cause: error });
    }
    return error;
  }

  // The players, event, game leader and teams read deleted rows too (paranoid: false): a result
  // is entered as it was played, also when one of them was deleted since (BAD-475).
  private async loadEncounter(encounterId: string): Promise<EncounterCompetition> {
    const encounter = await EncounterCompetition.findByPk(encounterId, {
      attributes: [
        "id",
        "visualCode",
        "shuttle",
        "startHour",
        "endHour",
        "homeTeamId",
        "awayTeamId",
      ],
      include: [
        {
          attributes: [
            "id",
            "visualCode",
            "order",
            "set1Team1",
            "set1Team2",
            "set2Team1",
            "set2Team2",
            "set3Team1",
            "set3Team2",
            "gameType",
            "winner",
          ],
          model: Game,
          include: [
            {
              attributes: ["id", "memberId", "gender", "firstName", "lastName"],
              model: Player,
              paranoid: false,
            },
          ],
        },
        {
          attributes: ["id"],
          model: DrawCompetition,
          include: [
            {
              attributes: ["id"],
              model: SubEventCompetition,
              include: [
                {
                  attributes: ["id", "visualCode", "season"],
                  model: EventCompetition,
                  paranoid: false,
                },
              ],
            },
          ],
        },
        {
          model: Player,
          as: "gameLeader",
          paranoid: false,
        },
        {
          model: Assembly,
        },
        {
          model: Team,
          as: "home",
          attributes: ["id", "name", "type"],
          paranoid: false,
        },
        {
          model: Team,
          as: "away",
          attributes: ["id", "name", "type"],
          paranoid: false,
        },
      ],
    });
    if (!encounter) {
      this.logger.error(`Encounter ${encounterId} not found`);
      throw new EnterScoresError(
        EnterScoresErrorCode.ENCOUNTER_NOT_FOUND,
        `Encounter ${encounterId} not found`
      );
    }
    return encounter;
  }

  private toPushedGames(games: Game[]) {
    return games.map((game) => ({
      order: game.order,
      gameType: game.gameType,
      winner: game.winner,
      sets: [
        [game.set1Team1, game.set1Team2],
        [game.set2Team1, game.set2Team2],
        [game.set3Team1, game.set3Team2],
      ]
        .filter(([team1, team2]) => team1 != null && team2 != null)
        .map(([team1, team2]) => `${team1}-${team2}`),
    }));
  }

  private async writeAuditLog(
    action: LoggingAction.ResultPushed | LoggingAction.ResultPushSkipped,
    encounter: EncounterCompetition,
    job: Job<{ encounterId: string }>,
    details: Record<string, unknown>
  ): Promise<void> {
    try {
      await Logging.create({
        action,
        meta: {
          encounterId: encounter.id,
          visualCode: encounter.visualCode,
          jobId: String(job.id),
          attempt: job.attemptsMade + 1,
          ...details,
        },
      });
    } catch (error: unknown) {
      this.logger.error(
        `Could not write ${action} audit log for encounter ${encounter.id}: ${(error as Error)?.message ?? error}`
      );
    }
  }

  private async sendNotificationEmail(
    encounter: EncounterCompetition,
    devEmailDestination: string | undefined
  ): Promise<void> {
    if (!devEmailDestination) return;
    try {
      const toernooiUrl = this.constructToernooiUrl(encounter);
      await this.mailingService.sendEnterScoresSuccessMail(
        encounter.id,
        { fullName: "Dev team", email: devEmailDestination, slug: "dev" },
        encounter.visualCode,
        toernooiUrl
      );
      this.logger.log(`Success email sent for encounter ${encounter.visualCode || encounter.id}`);
    } catch (emailError: unknown) {
      this.logger.error(
        "Failed to send success email:",
        (emailError as Error)?.message ?? emailError
      );
    }
  }

  private async validateRowMessages(): Promise<void> {
    this.logger.log("Validating rows for error messages");
    const errorMessages = await this.formPage.getRowErrorMessages();
    if (errorMessages.length > 0) {
      const errorText = errorMessages.join("; ");
      this.logger.error(`Row validation failed with messages: ${errorText}`);
      throw new EnterScoresError(
        EnterScoresErrorCode.ROW_VALIDATION,
        `Row validation failed: ${errorText}`
      );
    }
    this.logger.log("Row validation passed - no error messages found");
  }

  /**
   * Enters the games on the form. The row ids (and any mixed-doubles order fix) are written in a
   * transaction that stays open: it is committed only once toernooi.nl confirmed the save, so a
   * failed save never marks a game as being on toernooi.nl.
   */
  private async enterGamesWithTransaction(
    encounter: EncounterCompetition,
    job: Job<{ encounterId: string }>,
    games?: Game[]
  ): Promise<{ entered: Game[]; transactionId: string }> {
    const transactionId = await this._transactionManager.transaction();
    const transaction = await this._transactionManager.getTransaction(transactionId);
    if (!transaction) {
      throw new EnterScoresError(
        EnterScoresErrorCode.ENTER_GAMES,
        `Transaction ${transactionId} not found`
      );
    }
    try {
      const entered = games
        ? await this.formPage.enterGames(encounter, transaction, games)
        : await this.formPage.enterGames(encounter, transaction);
      return { entered, transactionId };
    } catch (error) {
      this.logger.error(
        "Error during enterGames, rolling back transaction:",
        (error as Error)?.message ?? error
      );
      await this._transactionManager.rollbackTransaction(transactionId);
      if (
        error instanceof EnterScoresError &&
        error.code === EnterScoresErrorCode.GAME_NOT_ENTERED
      ) {
        // The cause is in the encounter's data; retrying with backoff cannot fix it.
        job.discard();
        throw error;
      }
      if (error instanceof EnterScoresError && error.code === EnterScoresErrorCode.ENTER_GAMES) {
        throw error;
      }
      throw new EnterScoresError(
        EnterScoresErrorCode.ENTER_GAMES,
        (error as Error)?.message ?? String(error),
        { cause: error }
      );
    }
  }

  private async enterOptionalFields(encounter: EncounterCompetition): Promise<void> {
    if (encounter.gameLeader?.fullName) {
      this.logger.log(`Entering game leader ${encounter.gameLeader.fullName}`);
      await this.formPage.enterGameLeader(encounter.gameLeader.fullName);
    }
    if (encounter.shuttle) {
      this.logger.log(`Entering shuttle ${encounter.shuttle}`);
      await this.formPage.enterShuttle(encounter.shuttle);
    }
    if (encounter.startHour) {
      this.logger.log(`Entering start hour ${encounter.startHour}`);
      await this.formPage.enterStartHour(encounter.startHour);
    }
    if (encounter.endHour) {
      this.logger.log(`Entering end hour ${encounter.endHour}`);
      await this.formPage.enterEndHour(encounter.endHour);
    }
  }

  private async waitForSaveResult(): Promise<void> {
    let saveSucceeded = false;
    let saveFailureReason:
      | "navigation-timeout"
      | "row-validation"
      | "still-on-edit-page"
      | "dialog"
      | null = null;
    const saveWaitTimeout = 45000;

    // Set up navigation listener before clicking so we don't miss a fast redirect.
    const navPromise = this.formPage.waitForNavigation({
      waitUntil: "networkidle0",
      timeout: saveWaitTimeout,
    });
    navPromise.catch((lateErr: unknown) => {
      this.logger.debug(
        `Late navigation rejection (race already settled): ${lateErr instanceof Error ? lateErr.message : String(lateErr)}`
      );
    });

    const saveClicked = await this.formPage.clickSaveButton(5000);
    if (!saveClicked) {
      this.logger.error("Save button not found on page; cannot persist entered scores");
      throw new EnterScoresError(
        EnterScoresErrorCode.SAVE_BUTTON,
        "Save button not found on page; cannot persist entered scores"
      );
    }
    this.logger.debug("Save button found and clicked");
    this.logger.log("Save button clicked, waiting for navigation or error dialog");

    // Race: either navigation succeeds, or the "Foutmelding" error dialog appears (e.g. "DE4: ... heeft te veel wedstrijden gespeeld").
    type RaceResult = { type: "dialog"; message: string } | { type: "nav" } | { type: "timeout" };

    const waitForDialogResult = async (): Promise<RaceResult> => {
      const msg = await this.formPage.waitForSaveErrorDialog(saveWaitTimeout);
      if (msg != null && msg.length > 0) {
        return { type: "dialog", message: msg };
      }
      return new Promise<never>(() => {
        /* never resolves so race is won by nav */
      });
    };

    const waitForNavResult = async (): Promise<RaceResult> => {
      try {
        await navPromise;
        return { type: "nav" };
      } catch {
        return { type: "timeout" };
      }
    };

    const raceResult = await Promise.race([waitForDialogResult(), waitForNavResult()]);

    if (raceResult.type === "dialog") {
      this.logger.error(`Save rejected by toernooi.nl (error dialog): ${raceResult.message}`);
      throw new EnterScoresError(
        EnterScoresErrorCode.SAVE_DIALOG_ERROR,
        `Toernooi.nl showed an error after save: ${raceResult.message}`
      );
    }

    if (raceResult.type === "nav") {
      this.logger.log("Navigation after save completed");
      saveSucceeded = true;
    } else {
      saveFailureReason = "navigation-timeout";
      this.logger.warn(
        "Navigation after save button click failed (e.g. net::ERR_ABORTED at cookiewall); will check page state"
      );
      try {
        await this.formPage.waitForNetworkIdle({ idleTime: 1000, timeout: 15000 });
        this.logger.log("Network idle achieved after navigation timeout");
      } catch (networkError: unknown) {
        this.logger.warn(
          `Network idle also failed: ${(networkError as Error)?.message ?? networkError}`
        );
        await new Promise((resolve) => setTimeout(resolve, 3000));
        const fallbackUrl = this.formPage.getCurrentUrl();
        this.logger.log(`Current URL after fallback wait: ${fallbackUrl}`);
      }
      // After navigation timeout, check if the error dialog appeared (e.g. slow to render).
      const dialogMessage = await this.formPage.waitForSaveErrorDialog(2000);
      if (dialogMessage != null && dialogMessage.length > 0) {
        this.logger.error(`Save rejected by toernooi.nl (error dialog): ${dialogMessage}`);
        throw new EnterScoresError(
          EnterScoresErrorCode.SAVE_DIALOG_ERROR,
          `Toernooi.nl showed an error after save: ${dialogMessage}`
        );
      }
    }

    const currentUrl = this.formPage.getCurrentUrl();
    const rowErrorMessages = await this.formPage.getRowErrorMessages();
    this.logger.log(
      `Post-save page state: URL=${currentUrl}, rowErrorMessages=${rowErrorMessages.length}, saveSucceeded=${saveSucceeded}`
    );

    if (currentUrl.includes("matchresult.aspx")) {
      this.logger.error(
        `Post-save URL is still on matchresult.aspx (edit page), save did not trigger navigation: ${currentUrl}`
      );
      saveSucceeded = false;
      saveFailureReason = "still-on-edit-page";
    }
    if (rowErrorMessages.length > 0) {
      this.logger.warn(`Post-save row error messages: ${rowErrorMessages.join("; ")}`);
      saveSucceeded = false;
      saveFailureReason = "row-validation";
      this.logger.warn("Treating save as failed: row validation messages present after save");
    }

    // Navigation can fail even when save succeeded; use absence of row errors as success signal.
    // Do not treat as success if we're still on the edit page (still-on-edit-page).
    if (
      !saveSucceeded &&
      saveFailureReason === "navigation-timeout" &&
      rowErrorMessages.length === 0
    ) {
      this.logger.log("Post-save navigation failed but no row errors — treating as success");
      saveSucceeded = true;
    }

    if (saveSucceeded) return;

    let failureMessage = "Save may have failed.";
    if (saveFailureReason === "navigation-timeout") {
      failureMessage +=
        " Reason: navigation timeout after save button click. Scores may not have been persisted on the website.";
    } else if (saveFailureReason === "row-validation") {
      failureMessage += " Reason: row validation error messages present after save.";
    } else if (saveFailureReason === "still-on-edit-page") {
      failureMessage +=
        " Reason: post-save URL is still on matchresult.aspx (edit page); save did not trigger navigation.";
    } else {
      failureMessage += " Reason: unknown (no navigation success signal).";
    }
    if (currentUrl.includes("teammatch.aspx")) {
      failureMessage += ` Still on teammatch page (URL: ${currentUrl}).`;
    }
    if (rowErrorMessages.length > 0) {
      failureMessage += ` Row validation messages: ${rowErrorMessages.join("; ")}`;
    }
    throw new EnterScoresError(EnterScoresErrorCode.SAVE_FAILED, failureMessage);
  }

  private async step<T>(phase: EnterScoresPhase, run: () => Promise<T>): Promise<T> {
    this._currentPhase = phase;
    this.logger.log(`Step: ${phase}`);
    return run();
  }

  private async openBrowser(headless: boolean): Promise<void> {
    if (!this.formPage.hasPage()) {
      const browserFlags = [
        "--disable-features=PasswordManagerEnabled,AutofillKeyBoardAccessoryView,AutofillEnableAccountWalletStorage",
        "--disable-save-password-bubble",
        "--disable-credentials-enable-service",
        "--disable-credential-saving",
        "--password-store=basic",
        "--no-default-browser-check",
      ];
      await this.formPage.open(headless, browserFlags);
    }
  }

  private async assertSeasonOpen(
    encounter: EncounterCompetition,
    job: Job<{ encounterId: string }>
  ): Promise<void> {
    const season = encounter.drawCompetition?.subEventCompetition?.eventCompetition?.season;
    if (season == null || !isSeasonOpen(season, new Date())) {
      // Results of a closed season are final; a retried old job must never reach toernooi.nl.
      await this.writeAuditLog(LoggingAction.ResultPushSkipped, encounter, job, {
        reason: "season_closed",
        season,
      });
      job.discard();
      throw new EnterScoresError(
        EnterScoresErrorCode.SEASON_CLOSED,
        `Season ${season ?? "unknown"} of encounter ${encounter.visualCode} is closed; not pushing`
      );
    }
  }

  private async acceptCookiesOrContinue(): Promise<void> {
    try {
      await this.formPage.acceptCookies(20000);
      this.logger.log("✅ Cookie acceptance completed successfully");
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      if (this.isTimeoutError(error)) {
        this.logger.warn("Cookie acceptance timeout (continuing):", msg);
      } else if (msg.includes("Could not find element")) {
        this.logger.warn(
          "Cookie accept button not found (cookies likely already accepted, continuing):",
          msg
        );
      } else {
        const code =
          error instanceof ToernooiUnreachableError
            ? EnterScoresErrorCode.SITE_UNREACHABLE
            : EnterScoresErrorCode.COOKIE_ACCEPT;
        throw new EnterScoresError(code, msg, { cause: error });
      }
    }
  }

  private async signInOrConfirm(username: string, password: string): Promise<void> {
    this.logger.log(`Signing in as ${username}`);
    try {
      await this.formPage.signIn(username, password, 20000);
      this.logger.log("✅ Sign in completed successfully");
    } catch (error: unknown) {
      if (!this.isTimeoutError(error)) {
        throw new EnterScoresError(EnterScoresErrorCode.SIGN_IN, (error as Error).message, {
          cause: error,
        });
      }

      this.logger.warn("Sign in timeout - checking if signed in anyway");
      const signedIn = await this.formPage.waitForSignInConfirmation(5000).catch(() => false);
      if (!signedIn) {
        throw new EnterScoresError(
          EnterScoresErrorCode.SIGN_IN,
          `Sign in failed: ${(error as Error).message}`,
          { cause: error }
        );
      }
      this.logger.log("✅ User appears to be signed in despite timeout");
    }
  }

  /**
   * Reads what toernooi.nl already holds and decides how to push. Only an empty form or a result
   * that is, row by row, Badman's own may be pushed to; anything else is skipped and the job
   * discarded, because a result entered by a club or the sports commission is never overwritten
   * (C320 art. 62, confirmed by BV) and retrying cannot change that.
   */
  private async classifyExisting(
    encounter: EncounterCompetition,
    job: Job<{ encounterId: string }>
  ): Promise<Extract<ExistingResultClassification, { kind: "empty" | "matches_badman" }>> {
    const existing = await this.formPage.readExistingResult();
    const classification = classifyExistingResult(
      existing.rows,
      existing.resultEntered,
      playedGames(encounter),
      encounter.home?.type as SubEventTypeEnum | undefined
    );

    if (classification.kind === "empty" || classification.kind === "matches_badman") {
      return classification;
    }

    if (classification.kind === "conflict") {
      this.logger.warn(
        `Existing result of encounter ${encounter.visualCode} differs from Badman: ${classification.reason}`
      );
    }
    await this.writeAuditLog(LoggingAction.ResultPushSkipped, encounter, job, {
      reason: "result_present",
      existing: { filledRows: existing.filledRows, resultEntered: existing.resultEntered },
    });
    job.discard();
    throw new EnterScoresError(
      EnterScoresErrorCode.RESULT_ALREADY_PRESENT,
      `Toernooi.nl already has a result for encounter ${encounter.visualCode} (${existing.filledRows.length} filled games, entered: ${existing.resultEntered ?? "unknown"}); not overwriting`
    );
  }

  /** Stores the row match id of games found on toernooi.nl, as enterGames does for games it enters. */
  private async recordPresentGames(present: PresentGame[]): Promise<void> {
    const changed = present.filter(({ game, row }) => game.visualCode !== row.matchId);
    if (changed.length === 0) return;

    const transactionId = await this._transactionManager.transaction();
    const transaction = await this._transactionManager.getTransaction(transactionId);
    if (!transaction) {
      throw new EnterScoresError(
        EnterScoresErrorCode.ENTER_GAMES,
        `Transaction ${transactionId} not found`
      );
    }
    try {
      for (const { game, row } of changed) {
        this.logger.log(
          `Game ${game.id} visualCode ${game.visualCode ?? "unset"} set to ${row.matchId} (already on the form)`
        );
        game.visualCode = row.matchId;
        await game.save({ transaction });
      }
      await this._transactionManager.commitTransaction(transactionId);
    } catch (error) {
      await this._transactionManager.rollbackTransaction(transactionId);
      throw new EnterScoresError(
        EnterScoresErrorCode.ENTER_GAMES,
        `Could not record the games already on the form: ${(error as Error)?.message ?? error}`,
        { cause: error }
      );
    }
  }

  private toAlreadyPresent(present: PresentGame[]) {
    return present
      .map(({ game, row }) => ({ order: game.order, row: row.header }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  private async saveIfAllowed(
    encounter: EncounterCompetition,
    job: Job<{ encounterId: string }>,
    shouldSave: boolean,
    push: { mode: PushMode; enteredGames: Game[]; present: PresentGame[] },
    gamesTransactionId?: string
  ): Promise<void> {
    if (!shouldSave) {
      this.logger.log("Skipping save button because we are not in production");
      if (gamesTransactionId) {
        // Nothing was saved on toernooi.nl, so the entered games are not on it either.
        await this._transactionManager.rollbackTransaction(gamesTransactionId);
      }
      return;
    }
    if (push.mode !== "already_complete") {
      await this.waitForSaveResult();
    }
    if (gamesTransactionId) {
      await this._transactionManager.commitTransaction(gamesTransactionId);
      this.logger.log("enter games transaction committed after the save");
    }
    await encounter.update({ scoresSyncedAt: new Date() });
    await this.writeAuditLog(LoggingAction.ResultPushed, encounter, job, {
      mode: push.mode,
      games: this.toPushedGames(push.enteredGames),
      alreadyPresent: this.toAlreadyPresent(push.present),
    });
  }

  private async handleFailure(
    error: unknown,
    job: Job<{ encounterId: string }>,
    encounter: EncounterCompetition | null,
    encounterId: string,
    devEmailDestination: string | undefined
  ): Promise<void> {
    const maxAttempts = job.opts?.attempts ?? 1;
    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorCode = error instanceof EnterScoresError ? error.code : undefined;
    // A skipped or unenterable push is discarded, so there is no later attempt to report it on.
    const finalAttempt =
      errorCode === EnterScoresErrorCode.RESULT_ALREADY_PRESENT ||
      errorCode === EnterScoresErrorCode.SEASON_CLOSED ||
      errorCode === EnterScoresErrorCode.GAME_NOT_ENTERED ||
      isFinalAttempt(job.attemptsMade, maxAttempts);

    Sentry.setTag("processor", "enter-scores");
    Sentry.setTag("error_code", errorCode ?? "UNKNOWN");
    Sentry.setContext("job", {
      encounterId,
      encounterVisualCode: encounter?.visualCode ?? undefined,
      jobId: String(job.id),
      attemptsMade: job.attemptsMade + 1,
      maxAttempts,
      phase: this._currentPhase,
      errorCode,
      toernooiUrl: this.constructToernooiUrl(encounter ?? null),
    });

    this.logger.error(
      `EnterScores failed for encounter ${encounter?.visualCode ?? encounterId} [attempt ${job.attemptsMade + 1}/${maxAttempts}]: ${errorMessage}`
    );

    if (errorMessage.includes("Execution context was destroyed")) {
      this.logger.warn(
        "Execution context was destroyed (often transient; job will retry with a fresh browser)"
      );
    }
    if (
      errorMessage.includes("frame was detached") ||
      errorMessage.includes("Target closed") ||
      errorMessage.includes("detached Frame")
    ) {
      this.logger.warn(
        "Page/frame detached or target closed (transient; job will retry with a fresh browser)"
      );
    }
    if (errorMessage.includes("unreachable") || errorMessage.includes("net::ERR")) {
      this.logger.warn(
        "Toernooi.nl was likely unreachable; retry may succeed when the site is back."
      );
    }
    if (errorMessage.includes("ProtocolError") || errorMessage.includes("protocolTimeout")) {
      this.logger.warn(
        "CDP protocol timeout (browser connection overwhelmed or slow; job will retry with a fresh browser)"
      );
    }

    if (finalAttempt) {
      if (devEmailDestination) {
        try {
          // When failure happened before loadEncounter (e.g. browser open), load encounter so we can include the toernooi link in the email
          let encounterForUrl = encounter;
          if (!encounterForUrl) {
            try {
              encounterForUrl = await this.loadEncounter(encounterId);
            } catch {
              // Ignore; we'll send email without encounter link
            }
          }
          const toernooiUrl = this.constructToernooiUrl(encounterForUrl ?? null);
          await this.mailingService.sendEnterScoresFailedMail(
            encounterId,
            errorMessage,
            { fullName: "Dev team", email: devEmailDestination, slug: "dev" },
            encounterForUrl?.visualCode ?? encounter?.visualCode,
            toernooiUrl
          );
          this.logger.log(
            `Failure email sent for encounter ${encounterForUrl?.visualCode ?? encounter?.visualCode ?? encounterId}`
          );
        } catch (emailError: unknown) {
          this.logger.error(
            "Failed to send failure email:",
            (emailError as Error)?.message ?? emailError
          );
        }
      } else {
        this.logger.log(
          `Skipping failure email - no dev email destination configured for encounter ${encounter?.visualCode ?? encounterId}`
        );
      }
    } else {
      this.logger.warn(
        `Attempt ${job.attemptsMade + 1}/${maxAttempts} failed for encounter ${encounter?.visualCode ?? encounterId}, will retry`
      );
    }
  }

  private async cleanup(
    stopLockRenewal: () => void,
    hangBeforeBrowserCleanup: boolean
  ): Promise<void> {
    stopLockRenewal();
    try {
      if (!hangBeforeBrowserCleanup) {
        this.logger.log("Closing page...");
        await this.formPage.close();
        this.logger.log("Page cleanup completed");
      }
    } catch (error) {
      this.logger.error("Error during page cleanup:", (error as Error)?.message ?? error);
    }
  }

  @ProcessJob({
    name: Sync.EnterScores,
    concurrency: 1,
  })
  async enterScores(job: Job<{ encounterId: string }>) {
    // Start lock renewal immediately so the job doesn't get marked as stalled
    // while it waits in the serial queue behind other EnterScores jobs.
    const stopLockRenewal = startLockRenewal(job);

    // Serialize: wait for any previous EnterScores job to finish before starting.

    let release: () => void = () => {
      /* set below */
    };
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const waitFor = this._serialQueue;
    this._serialQueue = gate;

    this.logger.log(
      `🚀 Starting EnterScores job ${job.id} for encounter ${job.data.encounterId} (PID: ${process.pid}), waiting for serial lock…`
    );
    await waitFor;
    this.logger.log(
      `🔓 Serial lock acquired for job ${job.id} (encounter ${job.data.encounterId})`
    );

    try {
      await this._enterScoresImpl(job, stopLockRenewal);
    } finally {
      release();
    }
  }

  private async _enterScoresImpl(job: Job<{ encounterId: string }>, stopLockRenewal: () => void) {
    const hangBeforeBrowserCleanup = this.configService.get("HANG_BEFORE_BROWSER_CLEANUP") === true;

    const preflight = enterScoresPreflight({
      visualSyncEnabled: this.configService.get("VISUAL_SYNC_ENABLED") === true,
      enterScoresEnabled: this.configService.get("ENTER_SCORES_ENABLED") === true,
      nodeEnv: this.configService.get("NODE_ENV") ?? "development",
      username: this._username,
      password: this._password,
    });

    if (preflight.canProceed === false) {
      this.logger.error(preflight.reason);
      throw new EnterScoresError(EnterScoresErrorCode.PREFLIGHT, preflight.reason);
    }

    this.logger.log("Syncing encounters");
    const encounterId = job.data.encounterId;
    let encounter: EncounterCompetition | null = null;
    let enteredGames: Game[] = [];
    let gamesTransactionId: string | undefined;
    const devEmailDestination = this.configService.get<string>("DEV_EMAIL_DESTINATION");
    try {
      await this.step("browser_open", () => this.openBrowser(preflight.headless));
      const loaded = await this.step("load_encounter", () => this.loadEncounter(encounterId));
      encounter = loaded;
      await this.step("season_check", () => this.assertSeasonOpen(loaded, job));

      this.logger.log(
        `Entering scores for following encounter: Visual Code: ${loaded.visualCode}, Encounter id: ${encounterId}`
      );

      await this.step("cookie_accept", () => this.acceptCookiesOrContinue());
      await this.step("sign_in", () =>
        this.signInOrConfirm(preflight.username, preflight.password)
      );
      await this.step("edit_mode", () => this.formPage.enterEditMode(loaded));
      const existing = await this.step("existing_result_check", async () => {
        const classification = await this.classifyExisting(loaded, job);
        if (classification.kind === "matches_badman") {
          await this.recordPresentGames(classification.present);
        }
        return classification;
      });

      if (existing.kind === "matches_badman" && existing.missing.length === 0) {
        this.logger.log(
          `Toernooi.nl already holds the complete result of encounter ${loaded.visualCode}; nothing to enter`
        );
        await this.step("save", () =>
          this.saveIfAllowed(loaded, job, preflight.shouldSave, {
            mode: "already_complete",
            enteredGames: [],
            present: existing.present,
          })
        );
        return;
      }

      if (existing.kind === "empty") {
        await this.step("clear_fields", () => this.formPage.clearFields());
        ({ entered: enteredGames, transactionId: gamesTransactionId } = await this.step(
          "enter_games",
          () => this.enterGamesWithTransaction(loaded, job)
        ));
        await this.step("optional_fields", () => this.enterOptionalFields(loaded));
      } else {
        // Completing: nothing on the form is cleared and the header fields already there stay.
        this.logger.log(
          `Completing the result of encounter ${loaded.visualCode}: ${existing.missing.length} missing, ${existing.present.length} already present`
        );
        const missing = existing.missing;
        ({ entered: enteredGames, transactionId: gamesTransactionId } = await this.step(
          "enter_games",
          () => this.enterGamesWithTransaction(loaded, job, missing)
        ));
      }
      const present = existing.kind === "matches_badman" ? existing.present : [];

      await this.step("input_validation", () => this.formPage.enableInputValidation());
      await this.step("row_validation", () => this.validateRowMessages());
      await this.step("save", () =>
        this.saveIfAllowed(
          loaded,
          job,
          preflight.shouldSave,
          { mode: existing.kind === "empty" ? "fresh" : "completed", enteredGames, present },
          gamesTransactionId
        )
      );
      await this.step("notification", () =>
        this.sendNotificationEmail(loaded, devEmailDestination)
      );
    } catch (error: unknown) {
      if (gamesTransactionId) {
        // The save did not happen (or failed), so the entered games are not on toernooi.nl.
        // A no-op when saveIfAllowed already committed or rolled back.
        await this._transactionManager
          .rollbackTransaction(gamesTransactionId)
          .catch((e) => this.logger.error("Rolling back the enter games transaction failed", e));
      }
      const normalizedError = this.normalizePageError(error);
      await this.handleFailure(normalizedError, job, encounter, encounterId, devEmailDestination);
      throw normalizedError;
    } finally {
      await this.cleanup(stopLockRenewal, hangBeforeBrowserCleanup);
    }
  }
}
