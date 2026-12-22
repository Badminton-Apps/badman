import { forClub, holds, Permission } from "@badman/backend-authorization";
import {
  EncounterChange,
  EncounterChangeDate,
  EncounterCompetition,
  EventCompetition,
  Location,
  Logging,
  Player,
  SubEventCompetition,
} from "@badman/backend-database";
import {
  EncounterValidationError,
  EncounterValidationService,
  HallCapacity,
} from "@badman/backend-change-encounter";
import { NotificationService } from "@badman/backend-notifications";
import { Sync, SyncQueue, jobOptions } from "@badman/backend-queue";
import {
  ChangeEncounterDateStatus,
  ChangeEncounterParty,
  EncounterChangeAction,
  brusselsDayRange,
  competitionSeasonWindow,
  isInCompetitionSeason,
  LoggingAction,
  seasonOfEncounter,
} from "@badman/utils";
import { Injectable, Logger } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bull";
import * as Sentry from "@sentry/nestjs";
import { GraphQLError } from "graphql";
import { Queue } from "bull";
import { Transaction } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { assertUUID } from "../../../utils";
import { ErrorCode } from "../../../utils/error-codes";
import {
  FinalizeEncounterChangeInput,
  ProposeEncounterChangeDatesInput,
  TriageEncounterChangeInput,
} from "./encounter-change.input";
import {
  FinalizeEncounterChangeResult,
  ProposeEncounterChangeDatesResult,
  TriageEncounterChangeResult,
} from "./encounter-change.result";
import { assertMovingEncountersOpen } from "./moving-encounters-window";

@Injectable()
export class EncounterChangeService {
  private readonly logger = new Logger(EncounterChangeService.name);

  constructor(
    private readonly _sequelize: Sequelize,
    @InjectQueue(SyncQueue) private readonly syncQueue: Queue,
    private readonly notificationService: NotificationService,
    private readonly encounterValidationService: EncounterValidationService
  ) {}

  async propose(
    user: Player,
    input: ProposeEncounterChangeDatesInput
  ): Promise<ProposeEncounterChangeDatesResult> {
    this.logger.log(`[propose] encounterId=${input.encounterId} userId=${user.id}`);

    const encounter = await EncounterCompetition.findByPk(input.encounterId, {
      include: [
        { association: "home", paranoid: false },
        { association: "away", paranoid: false },
      ],
    });

    if (!encounter) {
      throw new GraphQLError(`Encounter not found: ${input.encounterId}`, {
        extensions: { code: ErrorCode.ENCOUNTER_NOT_FOUND },
      });
    }

    const homeTeam = await encounter.getHome({ paranoid: false });
    const awayTeam = await encounter.getAway({ paranoid: false });

    const isHome = await holds(
      user,
      forClub(homeTeam.clubId, Permission.ChangeEncounter),
      Permission.ChangeAnyEncounter
    );
    const isAway =
      !isHome &&
      (await holds(
        user,
        forClub(awayTeam.clubId, Permission.ChangeEncounter),
        Permission.ChangeAnyEncounter
      ));

    if (!isHome && !isAway) {
      this.logger.warn(`[propose] permission denied userId=${user.id} encounterId=${encounter.id}`);
      throw new GraphQLError("You do not have permission to propose dates for this encounter", {
        extensions: { code: ErrorCode.PERMISSION_DENIED },
      });
    }

    const party = isHome ? ChangeEncounterParty.HOME : ChangeEncounterParty.AWAY;
    this.logger.debug(`[propose] party=${party} encounterId=${encounter.id}`);

    await assertMovingEncountersOpen();

    const event = await this._loadEvent(encounter);

    const season = seasonOfEncounter(event?.season, encounter.date);
    for (const d of input.dates) {
      if (!isInCompetitionSeason(d.date, season)) {
        throw new GraphQLError(
          `Date ${d.date.toISOString()} is outside the competition season (Sep 1 – Apr 30)`,
          { extensions: { code: ErrorCode.DATE_OUT_OF_SEASON } }
        );
      }
    }

    const warnings = await this._validateDates(encounter, input.dates, "propose");

    const transaction = await this._sequelize.transaction();
    let encounterChange: EncounterChange | null = null;

    try {
      const latestChange = await EncounterChange.findOne({
        where: { encounterId: encounter.id },
        order: [["createdAt", "DESC"]],
        transaction,
      });

      if (latestChange) {
        const latestDates = await latestChange.getDates({ transaction });
        const wasAccepted = latestDates.some(
          (d) => d.status === ChangeEncounterDateStatus.ACCEPTED
        );
        encounterChange = wasAccepted ? null : latestChange;
      }

      if (!encounterChange) {
        this.logger.debug(`[propose] creating new EncounterChange for encounterId=${encounter.id}`);
        encounterChange = await EncounterChange.create(
          { encounterId: encounter.id, lastActionBy: party, lastActionAt: new Date() },
          { transaction }
        );
      }

      const existingDates = await encounterChange.getDates({ transaction });

      for (const d of input.dates) {
        const parsedDate = new Date(d.date);
        const duplicate = existingDates.find(
          (ed) =>
            ed.date?.getTime() === parsedDate.getTime() &&
            ed.status !== ChangeEncounterDateStatus.REJECTED
        );
        if (duplicate) {
          throw new GraphQLError(
            `Date ${parsedDate.toISOString()} is already proposed in this change request`,
            { extensions: { code: ErrorCode.DUPLICATE_DATE } }
          );
        }

        await EncounterChangeDate.create(
          {
            encounterChangeId: encounterChange.id,
            date: parsedDate,
            locationId: d.locationId,
            proposedBy: party,
            status: ChangeEncounterDateStatus.PENDING,
          },
          { transaction }
        );
        this.logger.debug(`[propose] inserted date=${parsedDate.toISOString()} party=${party}`);
      }

      encounterChange.lastActionBy = party;
      encounterChange.lastActionAt = new Date();
      await encounterChange.save({ transaction });

      await transaction.commit();
      this.logger.log(
        `[propose] committed encounterId=${encounter.id} dates=${input.dates.length}`
      );
    } catch (e) {
      this.logger.warn("[propose] rollback", e);
      await transaction.rollback();
      throw e;
    }

    const encounterForNotification = await EncounterCompetition.findByPk(input.encounterId);
    if (encounterForNotification) {
      this.notificationService.notifyEncounterChange(
        encounterForNotification,
        isHome,
        EncounterChangeAction.PROPOSE
      );
    }

    return { encounterChange, warnings };
  }

  async triage(
    user: Player,
    input: TriageEncounterChangeInput
  ): Promise<TriageEncounterChangeResult> {
    this.logger.log(`[triage] encounterChangeId=${input.encounterChangeId} userId=${user.id}`);

    const encounterChange = await EncounterChange.findByPk(input.encounterChangeId, {
      include: [
        {
          association: "encounter",
          include: [
            { association: "home", paranoid: false },
            { association: "away", paranoid: false },
          ],
        },
      ],
    });

    if (!encounterChange) {
      throw new GraphQLError(`EncounterChange not found: ${input.encounterChangeId}`, {
        extensions: { code: ErrorCode.ENCOUNTER_CHANGE_NOT_FOUND },
      });
    }

    const encounter = encounterChange.encounter;
    if (!encounter) {
      throw new GraphQLError(`Encounter not found: ${encounterChange.encounterId}`, {
        extensions: { code: ErrorCode.ENCOUNTER_NOT_FOUND },
      });
    }
    const awayTeam = await encounter.getAway({ paranoid: false });

    const isAway = await holds(
      user,
      forClub(awayTeam.clubId, Permission.ChangeEncounter),
      Permission.ChangeAnyEncounter
    );
    if (!isAway) {
      this.logger.warn(
        `[triage] permission denied userId=${user.id} encounterChangeId=${encounterChange.id}`
      );
      throw new GraphQLError("Only the away team may triage this change request", {
        extensions: { code: ErrorCode.PERMISSION_DENIED },
      });
    }

    await assertMovingEncountersOpen();

    const event = await this._loadEvent(encounter);

    const season = seasonOfEncounter(event?.season, encounter.date);

    for (const d of input.newDates ?? []) {
      if (!isInCompetitionSeason(d.date, season)) {
        throw new GraphQLError(
          `Date ${d.date.toISOString()} is outside the competition season (Sep 1 – Apr 30)`,
          { extensions: { code: ErrorCode.DATE_OUT_OF_SEASON } }
        );
      }
    }

    // Dates the away team accepts get the same checks as new dates (BAD-466).
    const endorseIds = input.endorseIds ?? [];
    const endorsed =
      endorseIds.length > 0
        ? (await encounterChange.getDates()).filter((d) => endorseIds.includes(d.id))
        : [];
    const endorsedDates = endorsed.flatMap((d) =>
      d.date ? [{ date: d.date, locationId: d.locationId }] : []
    );
    const warnings = await this._validateDates(
      encounter,
      [...endorsedDates, ...(input.newDates ?? [])],
      "triage"
    );
    // The rule check above may come from the validation cache; count the
    // accepted dates' halls again so a slot filled in the meantime refuses.
    for (const d of endorsedDates) {
      await this._assertHallNotFull(encounter, d.date, d.locationId, season, "triage");
    }

    const transaction = await this._sequelize.transaction();

    try {
      const allDates = await encounterChange.getDates({ transaction });

      for (const endorsementId of input.endorseIds ?? []) {
        const date = allDates.find((d) => d.id === endorsementId);
        if (!date || date.status !== ChangeEncounterDateStatus.PENDING) {
          throw new GraphQLError(
            `Date ${endorsementId} is not in PENDING status and cannot be endorsed`,
            {
              extensions: { code: ErrorCode.INVALID_STATE },
            }
          );
        }
        this.logger.debug(`[triage] endorsing dateId=${endorsementId}`);
        date.status = ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED;
        await date.save({ transaction });
      }

      for (const rejectionId of input.rejectIds ?? []) {
        const date = allDates.find((d) => d.id === rejectionId);
        if (
          !date ||
          (date.status !== ChangeEncounterDateStatus.PENDING &&
            date.status !== ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED)
        ) {
          throw new GraphQLError(
            `Date ${rejectionId} cannot be rejected — must be PENDING or TENTATIVELY_ACCEPTED`,
            { extensions: { code: ErrorCode.INVALID_STATE } }
          );
        }
        this.logger.debug(`[triage] rejecting dateId=${rejectionId}`);
        date.status = ChangeEncounterDateStatus.REJECTED;
        await date.save({ transaction });
      }

      for (const newDate of input.newDates ?? []) {
        const parsedDate = new Date(newDate.date);
        await EncounterChangeDate.create(
          {
            encounterChangeId: encounterChange.id,
            date: parsedDate,
            locationId: newDate.locationId,
            proposedBy: ChangeEncounterParty.AWAY,
            status: ChangeEncounterDateStatus.PENDING,
          },
          { transaction }
        );
        this.logger.debug(`[triage] counter-date inserted date=${parsedDate.toISOString()}`);
      }

      encounterChange.lastActionBy = ChangeEncounterParty.AWAY;
      encounterChange.lastActionAt = new Date();
      await encounterChange.save({ transaction });

      await transaction.commit();
      this.logger.log(`[triage] committed encounterChangeId=${encounterChange.id}`);
    } catch (e) {
      this.logger.warn("[triage] rollback", e);
      await transaction.rollback();
      throw e;
    }

    const encounterForNotification = await EncounterCompetition.findByPk(encounter.id);
    if (encounterForNotification) {
      const hasNewDates = (input.newDates ?? []).length > 0;
      const hasEndorsements = (input.endorseIds ?? []).length > 0;
      const hasRejections = (input.rejectIds ?? []).length > 0;

      let action: EncounterChangeAction;
      if (hasNewDates) {
        action = EncounterChangeAction.COUNTER;
      } else if (hasRejections && !hasEndorsements) {
        action = EncounterChangeAction.REJECT;
      } else {
        action = EncounterChangeAction.ENDORSE;
      }

      this.notificationService.notifyEncounterChange(encounterForNotification, false, action);
    }

    return { encounterChange, warnings };
  }

  async finalize(
    user: Player,
    input: FinalizeEncounterChangeInput
  ): Promise<FinalizeEncounterChangeResult> {
    this.logger.log(
      `[finalize] encounterChangeDateId=${input.encounterChangeDateId} userId=${user.id}`
    );

    const changeDate = await EncounterChangeDate.findByPk(input.encounterChangeDateId, {
      include: [
        {
          association: "encounterChange",
          include: [
            {
              association: "encounter",
              include: [
                { association: "home", paranoid: false },
                { association: "away", paranoid: false },
              ],
            },
          ],
        },
      ],
    });

    if (!changeDate) {
      throw new GraphQLError(`EncounterChangeDate not found: ${input.encounterChangeDateId}`, {
        extensions: { code: ErrorCode.ENCOUNTER_CHANGE_DATE_NOT_FOUND },
      });
    }

    const encounterChange = changeDate.encounterChange;
    if (!encounterChange) {
      throw new GraphQLError(`EncounterChange not found: ${changeDate.encounterChangeId}`, {
        extensions: { code: ErrorCode.ENCOUNTER_CHANGE_NOT_FOUND },
      });
    }
    const encounter = encounterChange.encounter;
    if (!encounter) {
      throw new GraphQLError(`Encounter not found: ${encounterChange.encounterId}`, {
        extensions: { code: ErrorCode.ENCOUNTER_NOT_FOUND },
      });
    }

    const homeTeam = await encounter.getHome({ paranoid: false });
    const isHome = await holds(
      user,
      forClub(homeTeam.clubId, Permission.ChangeEncounter),
      Permission.ChangeAnyEncounter
    );
    if (!isHome) {
      this.logger.warn(`[finalize] permission denied userId=${user.id} dateId=${changeDate.id}`);
      throw new GraphQLError("Only the home team may finalize an encounter date change", {
        extensions: { code: ErrorCode.PERMISSION_DENIED },
      });
    }

    const isEndorsed =
      changeDate.status === ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED ||
      changeDate.proposedBy === ChangeEncounterParty.AWAY;

    if (!isEndorsed) {
      throw new GraphQLError(
        "This date has not been endorsed by the away team and cannot be finalized",
        { extensions: { code: ErrorCode.DATE_NOT_ENDORSED } }
      );
    }

    await assertMovingEncountersOpen();

    const event = await this._loadEvent(encounter);
    const season = seasonOfEncounter(event?.season, encounter.date);

    if (!changeDate.date) {
      throw new GraphQLError("This proposal has no date and cannot be finalized", {
        extensions: { code: ErrorCode.INVALID_STATE },
      });
    }

    const warnings = await this._validateDates(
      encounter,
      [{ date: changeDate.date, locationId: changeDate.locationId }],
      "finalize"
    );

    const newDate = changeDate.date;
    const transaction = await this._sequelize.transaction();

    try {
      // Pending proposals do not reserve a place, so two confirmations can
      // compete for the last free place of a slot. Confirmations for the same
      // hall wait for each other here, and the count inside this transaction
      // sees the ones committed before (BAD-464).
      const hallId = changeDate.locationId ?? encounter.locationId;
      if (hallId) {
        await this._lockHall(hallId, transaction);
        await this._assertHallNotFull(encounter, newDate, hallId, season, "finalize", transaction);
      }

      const allDates = await encounterChange.getDates({ transaction });

      changeDate.status = ChangeEncounterDateStatus.ACCEPTED;
      await changeDate.save({ transaction });
      this.logger.debug(`[finalize] dateId=${changeDate.id} → ACCEPTED`);

      for (const sibling of allDates) {
        if (
          sibling.id !== changeDate.id &&
          (sibling.status === ChangeEncounterDateStatus.PENDING ||
            sibling.status === ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED)
        ) {
          sibling.status = ChangeEncounterDateStatus.RESOLVED;
          await sibling.save({ transaction });
          this.logger.debug(`[finalize] dateId=${sibling.id} → RESOLVED`);
        }
      }

      if (!encounter.originalDate) {
        encounter.originalDate = encounter.date;
      }
      encounter.date = newDate;

      if (changeDate.locationId && changeDate.locationId !== encounter.locationId) {
        if (!encounter.originalLocationId) {
          encounter.originalLocationId = encounter.locationId;
        }
        encounter.locationId = changeDate.locationId;
      }

      await encounter.save({ transaction });

      await Logging.create(
        {
          action: LoggingAction.EncounterChanged,
          playerId: user.id,
          meta: {
            encounterId: encounter.id,
            date: encounter.date,
            originalDate: encounter.originalDate,
          },
        },
        { transaction }
      );

      await transaction.commit();
      this.logger.log(`[finalize] committed encounterId=${encounter.id} date=${changeDate.date}`);
    } catch (e) {
      this.logger.warn("[finalize] rollback", e);
      await transaction.rollback();
      throw e;
    }

    try {
      await this.syncQueue.add(
        Sync.ChangeDate,
        { encounterId: encounter.id },
        jobOptions(Sync.ChangeDate)
      );
      this.logger.debug(`[finalize] sync job queued encounterId=${encounter.id}`);
    } catch (syncError) {
      this.logger.error(
        `[finalize] failed to queue sync job encounterId=${encounter.id}`,
        syncError
      );
      Sentry.captureException(syncError);
    }

    const updatedEncounter = await EncounterCompetition.findByPk(encounter.id);
    if (updatedEncounter) {
      const locationHasChanged =
        encounter.originalLocationId != null &&
        encounter.originalLocationId !== encounter.locationId;
      this.notificationService.notifyEncounterChangeFinished(updatedEncounter, locationHasChanged);
    }

    return { encounter: updatedEncounter ?? encounter, encounterChange, warnings };
  }

  /**
   * Resolves all open proposals for an encounter after an admin date change.
   * Marks every PENDING/TENTATIVELY_ACCEPTED EncounterChangeDate as RESOLVED
   * and inserts a new ACCEPTED entry for the admin-chosen date.
   * Must be called inside an existing transaction.
   */
  async resolveProposalsForAdminChange(
    encounterId: string,
    date: Date,
    locationId: string | undefined,
    transaction: import("sequelize").Transaction
  ): Promise<void> {
    let encounterChange = await EncounterChange.findOne({
      where: { encounterId },
      transaction,
    });

    if (!encounterChange) {
      encounterChange = await EncounterChange.create(
        { encounterId, lastActionBy: ChangeEncounterParty.HOME, lastActionAt: new Date() },
        { transaction }
      );
      this.logger.debug(
        `[resolveProposalsForAdminChange] created new EncounterChange for encounterId=${encounterId}`
      );
    }

    const openDates = await encounterChange.getDates({ transaction });
    for (const d of openDates) {
      if (
        d.status === ChangeEncounterDateStatus.PENDING ||
        d.status === ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED
      ) {
        d.status = ChangeEncounterDateStatus.RESOLVED;
        await d.save({ transaction });
        this.logger.debug(`[resolveProposalsForAdminChange] dateId=${d.id} → RESOLVED`);
      }
    }

    await EncounterChangeDate.create(
      {
        encounterChangeId: encounterChange.id,
        date,
        locationId,
        proposedBy: ChangeEncounterParty.HOME,
        status: ChangeEncounterDateStatus.ACCEPTED,
      },
      { transaction }
    );
    this.logger.debug(
      `[resolveProposalsForAdminChange] created ACCEPTED date=${date.toISOString()} for encounterId=${encounterId}`
    );
  }

  private async _loadEvent(encounter: EncounterCompetition): Promise<EventCompetition | null> {
    const draw = await encounter.getDrawCompetition({
      include: [{ model: SubEventCompetition, attributes: ["id", "eventId"] }],
    });
    return EventCompetition.findByPk(draw?.subEventCompetition?.eventId);
  }

  /**
   * The free places per time slot in the halls the encounter can move to
   * (BAD-464): the home club's halls and the encounter's own hall, for the
   * event's season, limited to the days of the competition season. The
   * counting is the full-hall check's. Who may read it is declared on the query.
   */
  async hallCapacity(input: {
    encounterId: string;
    from: Date;
    to: Date;
  }): Promise<HallCapacity[]> {
    assertUUID(input.encounterId, "encounterId");
    if (new Date(input.to) < new Date(input.from)) {
      throw new GraphQLError("The range must end after it starts", {
        extensions: { code: ErrorCode.BAD_USER_INPUT },
      });
    }

    const encounter = await EncounterCompetition.findByPk(input.encounterId, {
      attributes: ["id", "date", "locationId", "drawId"],
      include: [{ association: "home", attributes: ["id", "clubId"], paranoid: false }],
    });
    if (!encounter) {
      throw new GraphQLError(`Encounter not found: ${input.encounterId}`, {
        extensions: { code: ErrorCode.ENCOUNTER_NOT_FOUND },
      });
    }

    const event = await this._loadEvent(encounter);
    const season = seasonOfEncounter(event?.season, encounter.date);

    // Only the days of the competition season, the dates propose accepts.
    const seasonDays = brusselsDayRange(competitionSeasonWindow(season));
    const from = new Date(Math.max(new Date(input.from).getTime(), seasonDays.start.getTime()));
    const to = new Date(
      Math.min(new Date(input.to).getTime(), seasonDays.endExclusive.getTime() - 1)
    );
    if (to < from) {
      return [];
    }

    const clubHalls = encounter.home?.clubId
      ? await Location.findAll({ attributes: ["id"], where: { clubId: encounter.home.clubId } })
      : [];
    const locationIds = [
      ...new Set(
        [encounter.locationId, ...clubHalls.map((hall) => hall.id)].filter(
          (id): id is string => !!id
        )
      ),
    ];

    return this.encounterValidationService.hallCapacity({ locationIds, season, from, to });
  }

  /**
   * Serialises confirmations per hall until the transaction ends. Postgres
   * only; other databases (tests) skip it.
   */
  private async _lockHall(locationId: string, transaction: Transaction): Promise<void> {
    if (this._sequelize.getDialect() !== "postgres") {
      return;
    }
    await this._sequelize.query("SELECT pg_advisory_xact_lock(hashtext(:key))", {
      replacements: { key: `encounter-location:${locationId}` },
      transaction,
    });
  }

  /**
   * Refuses a date whose time slot in the hall is full, counted straight from
   * the database (C320: an encounter needs 2 courts; BAD-464). A date without
   * a hall uses the encounter's.
   */
  private async _assertHallNotFull(
    encounter: EncounterCompetition,
    date: Date,
    locationId: string | null | undefined,
    season: number,
    context: string,
    transaction?: Transaction
  ): Promise<void> {
    const hallId = locationId ?? encounter.locationId;
    if (!hallId) {
      return;
    }
    const errors = await this.encounterValidationService.locationCapacityErrors(
      { encounterId: encounter.id, date: new Date(date), locationId: hallId, season },
      transaction
    );
    if (errors.length > 0) {
      this.logger.warn(`[${context}] hall full encounterId=${encounter.id} locationId=${hallId}`);
      throw new GraphQLError(errors[0].message, {
        extensions: { code: ErrorCode.VALIDATION_FAILED, errors },
      });
    }
  }

  /**
   * Runs the change-encounter rules on the given dates. Errors (a date in the
   * past, a forbidden date, no time slot in the hall, a full slot in the hall
   * (BAD-464)) refuse the whole call. Warnings do not: the other half, the
   * start hour, a week of the other competition, a discouraged date or a
   * public holiday (BAD-465). They run when a date is proposed, accepted by the
   * away team and confirmed by the home team, so a date that cannot work is
   * refused at the first step (BAD-466). A date without a hall uses the
   * encounter's.
   */
  private async _validateDates(
    encounter: EncounterCompetition,
    dates: { date: Date; locationId?: string | null }[],
    context: string
  ): Promise<EncounterValidationError<unknown>[]> {
    // Nothing to check, e.g. a triage that only rejects dates
    if (dates.length === 0) {
      return [];
    }
    this.logger.debug(`[${context}] running validation for encounterId=${encounter.id}`);
    const validationResult = await this.encounterValidationService.validate({
      encounterId: encounter.id,
      suggestedDates: dates.map((d) => ({
        date: new Date(d.date),
        locationId: (d.locationId ?? encounter.locationId)!,
      })),
    });

    if (!validationResult.valid) {
      this.logger.warn(
        `[${context}] validation failed encounterId=${encounter.id}`,
        validationResult.errors
      );
      const firstError = validationResult.errors?.[0];
      throw new GraphQLError(firstError?.message ?? "Validation failed for the proposed date", {
        extensions: { code: ErrorCode.VALIDATION_FAILED, errors: validationResult.errors },
      });
    }

    return validationResult.warnings ?? [];
  }
}
