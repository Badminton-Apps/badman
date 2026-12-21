import { alsoRunInTimezone } from "../../../../../../jest.also-run-in-timezone";
import {
  AdminSetting,
  EncounterChange,
  EncounterChangeDate,
  EncounterCompetition,
  EventCompetition,
  Location,
  Logging,
  Player,
} from "@badman/backend-database";
import { ExceptionRule } from "@badman/backend-change-encounter";
import { ChangeEncounterDateStatus, ChangeEncounterParty } from "@badman/utils";
import { ErrorCode } from "../../../utils/error-codes";
import { EncounterChangeService } from "./encounter-change.service";

/**
 * The moving window and the season checks of the change-request flow.
 *
 * Clubs propose, accept and confirm new dates only inside the one window
 * Badminton Vlaanderen sets in the admin panel, the `movingEncounters` setting
 * (BAD-423). It replaced the deadlines per competition and half that BAD-391
 * pinned here; those fields on the event are no longer read.
 *
 * Proposed dates must fall in the competition season. An event without a
 * season uses the season of the encounter's date, which switches on 1 July
 * (BAD-397). The season window uses the Brussels calendar date (spec 039,
 * FR-010a), so the boundary tests are written in Brussels time.
 *
 * The checks run before the transaction and before the rule validation, so a
 * transaction or validate call that throws CHECKS_PASSED means every window
 * and season check let the request through.
 * Tests run with TZ=Europe/Brussels, as production does (jest.global-setup.js).
 */
const CHECKS_PASSED = "CHECKS_PASSED";

const at = (iso: string) => new Date(iso);

type EventFixture = {
  season?: number | null;
  changeCloseRequestDatePeriod1?: Date | null;
  changeCloseRequestDatePeriod2?: Date | null;
} | null;

type WindowSetting = Pick<AdminSetting, "enabled" | "startDate" | "endDate"> | null;

// 2 November – 18 December 2026, switch off: the dates decide.
const novemberToDecember: WindowSetting = {
  enabled: false,
  startDate: "2026-11-02",
  endDate: "2026-12-18",
};
const switchedOn: WindowSetting = { enabled: true, startDate: null, endDate: null };

describe("EncounterChangeService moving window and season checks", () => {
  let service: EncounterChangeService;
  let validate: jest.Mock;
  let transaction: jest.Mock;
  let movingSetting: jest.SpyInstance;

  const user = {
    id: "user-1",
    hasAnyPermission: jest.fn().mockResolvedValue(true),
  } as unknown as Player;

  const encounterWith = (date: Date | undefined, event: EventFixture) => {
    const encounter = {
      id: "encounter-1",
      date,
      locationId: "location-1",
      getHome: jest.fn().mockResolvedValue({ clubId: "club-home" }),
      getAway: jest.fn().mockResolvedValue({ clubId: "club-away" }),
      getDrawCompetition: jest
        .fn()
        .mockResolvedValue(event ? { subEventCompetition: { eventId: "event-1" } } : null),
    };
    jest
      .spyOn(EventCompetition, "findByPk")
      .mockResolvedValue(event as unknown as EventCompetition);
    return encounter;
  };

  const event2026 = (overrides: Partial<NonNullable<EventFixture>> = {}): EventFixture => ({
    season: 2026,
    ...overrides,
  });

  const propose = (encounterDate: Date | undefined, event: EventFixture, proposed: Date) => {
    const encounter = encounterWith(encounterDate, event);
    jest
      .spyOn(EncounterCompetition, "findByPk")
      .mockResolvedValue(encounter as unknown as EncounterCompetition);
    return service.propose(user, {
      encounterId: "encounter-1",
      dates: [{ date: proposed, locationId: "location-1" }],
    } as never);
  };

  const triage = (encounterDate: Date | undefined, event: EventFixture, newDate: Date) => {
    const encounter = encounterWith(encounterDate, event);
    jest.spyOn(EncounterChange, "findByPk").mockResolvedValue({
      id: "change-1",
      encounterId: "encounter-1",
      encounter,
    } as unknown as EncounterChange);
    return service.triage(user, {
      encounterChangeId: "change-1",
      newDates: [{ date: newDate, locationId: "location-1" }],
    } as never);
  };

  const finalize = (encounterDate: Date | undefined, event: EventFixture) => {
    const encounter = encounterWith(encounterDate, event);
    jest.spyOn(EncounterChangeDate, "findByPk").mockResolvedValue({
      id: "date-1",
      date: at("2027-02-20T19:00:00.000Z"),
      status: ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED,
      proposedBy: ChangeEncounterParty.AWAY,
      encounterChange: { id: "change-1", encounterId: "encounter-1", encounter },
    } as unknown as EncounterChangeDate);
    return service.finalize(user, { encounterChangeDateId: "date-1" } as never);
  };

  const passes = (promise: Promise<unknown>) => expect(promise).rejects.toThrow(CHECKS_PASSED);
  const rejectsWith = (promise: Promise<unknown>, code: string) =>
    expect(promise).rejects.toMatchObject({ extensions: { code } });

  beforeEach(() => {
    transaction = jest.fn().mockRejectedValue(new Error(CHECKS_PASSED));
    validate = jest.fn().mockRejectedValue(new Error(CHECKS_PASSED));
    service = new EncounterChangeService(
      { transaction } as never,
      {} as never,
      {} as never,
      { validate } as never
    );
    movingSetting = jest
      .spyOn(AdminSetting, "findOne")
      .mockResolvedValue(switchedOn as AdminSetting);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const now = (iso: string) =>
    jest.useFakeTimers({ doNotFake: ["nextTick"] }).setSystemTime(at(iso));

  const windowIs = (setting: WindowSetting) =>
    movingSetting.mockResolvedValue(setting as AdminSetting);

  describe("moving window from the admin setting (BAD-423)", () => {
    const encounterDate = at("2027-02-13T19:00:00.000Z");
    const proposed = at("2027-02-20T19:00:00.000Z");

    beforeEach(() => windowIs(novemberToDecember));

    it("reads the movingEncounters setting", async () => {
      now("2026-11-15T12:00:00.000Z");
      await passes(propose(encounterDate, event2026(), proposed));
      expect(movingSetting).toHaveBeenCalledWith({ where: { key: "movingEncounters" } });
    });

    it("opens on the first day at 00:00 Brussels time", async () => {
      now("2026-11-01T22:59:59.999Z");
      await rejectsWith(propose(encounterDate, event2026(), proposed), ErrorCode.DEADLINE_PASSED);
      now("2026-11-01T23:00:00.000Z");
      await passes(propose(encounterDate, event2026(), proposed));
    });

    it("stays open on the last day up to 23:59 Brussels time", async () => {
      now("2026-12-18T22:59:00.000Z");
      await passes(propose(encounterDate, event2026(), proposed));
    });

    it("is closed on the day after the last day", async () => {
      now("2026-12-18T23:00:00.000Z");
      await rejectsWith(propose(encounterDate, event2026(), proposed), ErrorCode.DEADLINE_PASSED);
      now("2026-12-19T12:00:00.000Z");
      await rejectsWith(propose(encounterDate, event2026(), proposed), ErrorCode.DEADLINE_PASSED);
    });

    it("tells the client when the window opens and closes, and saves nothing", async () => {
      now("2026-12-20T12:00:00.000Z");
      await expect(propose(encounterDate, event2026(), proposed)).rejects.toMatchObject({
        extensions: {
          code: ErrorCode.DEADLINE_PASSED,
          opensAt: "2026-11-01T23:00:00.000Z",
          closesAt: "2026-12-18T23:00:00.000Z",
        },
      });
      expect(validate).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    });

    it("is open when the switch is on, outside the dates", async () => {
      windowIs({ ...novemberToDecember!, enabled: true });
      now("2027-02-01T12:00:00.000Z");
      await passes(propose(encounterDate, event2026(), proposed));
    });

    it("is closed without a movingEncounters setting", async () => {
      windowIs(null);
      now("2026-11-15T12:00:00.000Z");
      await rejectsWith(propose(encounterDate, event2026(), proposed), ErrorCode.DEADLINE_PASSED);
    });

    it("no longer uses the deadlines of the competition", async () => {
      now("2026-11-15T12:00:00.000Z");
      const passedDeadlines = event2026({
        changeCloseRequestDatePeriod1: at("2026-10-01T00:00:00.000Z"),
        changeCloseRequestDatePeriod2: at("2026-10-01T00:00:00.000Z"),
      });
      await passes(propose(encounterDate, passedDeadlines, proposed));

      now("2026-12-20T12:00:00.000Z");
      const laterDeadlines = event2026({
        changeCloseRequestDatePeriod1: at("2027-03-01T00:00:00.000Z"),
        changeCloseRequestDatePeriod2: at("2027-03-01T00:00:00.000Z"),
      });
      await rejectsWith(
        propose(encounterDate, laterDeadlines, proposed),
        ErrorCode.DEADLINE_PASSED
      );
    });

    it("is one window for every competition, also an encounter without an event", async () => {
      now("2026-12-20T12:00:00.000Z");
      await rejectsWith(propose(encounterDate, null, proposed), ErrorCode.DEADLINE_PASSED);
    });

    it("applies to accepting and counter-proposing (triage)", async () => {
      now("2026-12-18T22:59:00.000Z");
      await passes(triage(encounterDate, event2026(), proposed));
      now("2026-12-18T23:00:00.000Z");
      await rejectsWith(triage(encounterDate, event2026(), proposed), ErrorCode.DEADLINE_PASSED);
    });

    it("applies to confirming (finalize), before the date checks", async () => {
      now("2026-11-01T23:00:00.000Z");
      await passes(finalize(encounterDate, event2026()));
      expect(validate).toHaveBeenCalled();

      validate.mockClear();
      now("2026-12-18T23:00:00.000Z");
      await rejectsWith(finalize(encounterDate, event2026()), ErrorCode.DEADLINE_PASSED);
      expect(validate).not.toHaveBeenCalled();
    });
  });

  describe("competition season window for proposed dates (propose)", () => {
    const encounterDate = at("2026-12-15T19:00:00.000Z");

    beforeEach(() => now("2026-11-15T12:00:00.000Z"));

    it.each([
      ["31 August 23:59:59.999", false, "2026-08-31T23:59:59.999+02:00"],
      ["1 September 00:00", true, "2026-09-01T00:00:00.000+02:00"],
      ["30 April 23:59:59.999", true, "2027-04-30T23:59:59.999+02:00"],
      ["1 May 00:00", false, "2027-05-01T00:00:00.000+02:00"],
    ])("season 2026, %s Brussels time → in season: %s", async (_label, inSeason, iso) => {
      const result = propose(encounterDate, event2026(), at(iso));
      if (inSeason) {
        await passes(result);
      } else {
        await rejectsWith(result, ErrorCode.DATE_OUT_OF_SEASON);
      }
    });

    it("uses the Brussels date of a proposed date (FR-010a)", async () => {
      // 31 August 22:30 UTC is 1 September 00:30 in Brussels.
      await passes(propose(encounterDate, event2026(), at("2026-08-31T22:30:00.000Z")));
      // 30 April 22:30 UTC is 1 May 00:30 in Brussels.
      await rejectsWith(
        propose(encounterDate, event2026(), at("2027-04-30T22:30:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );
    });

    const noSeason = () => event2026({ season: null });

    it("an event without a season uses the season of the encounter's date (BAD-397)", async () => {
      now("2027-02-10T12:00:00.000Z");

      await passes(propose(encounterDate, noSeason(), at("2027-02-20T19:00:00.000Z")));
      await rejectsWith(
        propose(encounterDate, noSeason(), at("2027-09-15T19:00:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );
    });

    it("an event without a season keeps the encounter's season in May (BAD-397)", async () => {
      // Badminton Vlaanderen confirmed (BAD-397) that May still belongs to the
      // season that ended in April, so the enrollment switch on 1 May does not
      // move the encounter to the next season.
      now("2027-05-01T12:00:00.000Z");

      await passes(propose(encounterDate, noSeason(), at("2027-02-20T19:00:00.000Z")));
      await rejectsWith(
        propose(encounterDate, noSeason(), at("2027-09-15T19:00:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );
    });

    it("an exceptional May encounter of an event without a season belongs to the season that ended in April (BAD-397)", async () => {
      now("2027-05-21T12:00:00.000Z");
      const mayEncounter = at("2027-05-20T19:00:00.000Z");

      await passes(propose(mayEncounter, noSeason(), at("2027-04-24T19:00:00.000Z")));
      await rejectsWith(
        propose(mayEncounter, noSeason(), at("2027-09-15T19:00:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );
    });

    it("an event without a season uses the encounter's season, not today's, after 1 July (BAD-397)", async () => {
      // Today is already in season 2027; the force-majeure encounter of 20 May
      // 2027 still belongs to season 2026.
      now("2027-07-15T12:00:00.000Z");
      const mayEncounter = at("2027-05-20T19:00:00.000Z");

      await passes(propose(mayEncounter, noSeason(), at("2027-02-20T19:00:00.000Z")));
      await rejectsWith(
        propose(mayEncounter, noSeason(), at("2027-09-15T19:00:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );
    });

    it("an undated encounter of an event without a season uses today's encounter season (BAD-397)", async () => {
      now("2027-05-01T12:00:00.000Z");

      await passes(propose(undefined, noSeason(), at("2027-02-20T19:00:00.000Z")));
      await rejectsWith(
        propose(undefined, noSeason(), at("2027-09-15T19:00:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );

      now("2027-07-01T12:00:00.000Z");
      await passes(propose(undefined, noSeason(), at("2027-09-15T19:00:00.000Z")));
    });

    it("an encounter without an event uses the season of its date (BAD-397)", async () => {
      now("2027-05-01T12:00:00.000Z");
      await passes(propose(encounterDate, null, at("2027-02-20T19:00:00.000Z")));
      await rejectsWith(
        propose(encounterDate, null, at("2027-09-15T19:00:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );
    });
  });

  describe("triage uses the same season checks", () => {
    it("accepts a counter-date inside the season", async () => {
      now("2026-11-15T12:00:00.000Z");
      await passes(
        triage(at("2026-12-15T19:00:00.000Z"), event2026(), at("2026-12-20T19:00:00.000Z"))
      );
    });

    it("an event without a season uses the encounter's season, not today's (BAD-397)", async () => {
      // Today is already in season 2027; the force-majeure encounter of 20 May
      // 2027 still belongs to season 2026.
      now("2027-07-15T12:00:00.000Z");
      const event = event2026({ season: null });
      const mayEncounter = at("2027-05-20T19:00:00.000Z");

      await passes(triage(mayEncounter, event, at("2027-02-25T19:00:00.000Z")));
      await rejectsWith(
        triage(mayEncounter, event, at("2027-09-15T19:00:00.000Z")),
        ErrorCode.DATE_OUT_OF_SEASON
      );
    });
  });
});

/**
 * The change-encounter rules (hall, blocked dates, halves, past dates) run at
 * every step: when a date is proposed, accepted by the away team, and
 * confirmed by the home team (BAD-466). Only the away team rejects dates.
 */
describe("EncounterChangeService date checks at every step (BAD-466)", () => {
  let service: EncounterChangeService;
  let validate: jest.Mock;
  let transaction: jest.Mock;

  const proposed = at("2027-02-20T19:00:00.000Z");
  const failed = {
    valid: false,
    errors: [{ message: "all.competition.change-encounter.errors.past-date" }],
  };

  const userWith = (clubs: string[]) =>
    ({
      id: "user-1",
      hasAnyPermission: jest.fn(async (perms: string[]) =>
        perms.some((p) => clubs.some((club) => p === `${club}_change:encounter`))
      ),
    }) as unknown as Player;

  const encounter = {
    id: "encounter-1",
    date: at("2027-02-13T19:00:00.000Z"),
    locationId: "location-1",
    getHome: jest.fn().mockResolvedValue({ clubId: "club-home" }),
    getAway: jest.fn().mockResolvedValue({ clubId: "club-away" }),
    getDrawCompetition: jest.fn().mockResolvedValue(null),
  };

  const changeDates = [
    { id: "date-1", date: at("2027-02-27T19:00:00.000Z"), locationId: "location-2" },
    { id: "date-2", date: at("2027-03-06T19:00:00.000Z"), locationId: null },
  ];

  const encounterChange = () =>
    ({
      id: "change-1",
      encounterId: "encounter-1",
      encounter,
      getDates: jest.fn().mockResolvedValue(changeDates),
    }) as unknown as EncounterChange;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick"] }).setSystemTime(at("2027-01-15T12:00:00.000Z"));
    transaction = jest.fn().mockRejectedValue(new Error(CHECKS_PASSED));
    validate = jest.fn().mockResolvedValue({ valid: true, errors: [] });
    service = new EncounterChangeService(
      { transaction } as never,
      {} as never,
      {} as never,
      { validate, locationCapacityErrors: jest.fn().mockResolvedValue([]) } as never
    );
    jest
      .spyOn(EncounterCompetition, "findByPk")
      .mockResolvedValue(encounter as unknown as EncounterCompetition);
    jest.spyOn(EventCompetition, "findByPk").mockResolvedValue(null);
    jest.spyOn(EncounterChange, "findByPk").mockResolvedValue(encounterChange());
    jest.spyOn(AdminSetting, "findOne").mockResolvedValue(switchedOn as AdminSetting);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const suggestedDates = () => validate.mock.calls[0][0].suggestedDates;

  describe("propose", () => {
    const propose = () =>
      service.propose(userWith(["club-home"]), {
        encounterId: "encounter-1",
        dates: [{ date: proposed }, { date: proposed, locationId: "location-2" }],
      } as never);

    it("checks the proposed dates, with the encounter's hall when a date has none", async () => {
      await expect(propose()).rejects.toThrow(CHECKS_PASSED);
      expect(suggestedDates()).toEqual([
        { date: proposed, locationId: "location-1" },
        { date: proposed, locationId: "location-2" },
      ]);
    });

    it("refuses a date that fails a check, before anything is saved", async () => {
      validate.mockResolvedValue(failed);
      await expect(propose()).rejects.toMatchObject({
        extensions: { code: ErrorCode.VALIDATION_FAILED, errors: failed.errors },
      });
      expect(transaction).not.toHaveBeenCalled();
    });
  });

  describe("triage", () => {
    const triage = (input: object, clubs = ["club-away"]) =>
      service.triage(userWith(clubs), { encounterChangeId: "change-1", ...input } as never);

    it("checks the dates the away team accepts and its counter-dates together", async () => {
      await expect(
        triage({ endorseIds: ["date-2"], newDates: [{ date: proposed }] })
      ).rejects.toThrow(CHECKS_PASSED);
      expect(suggestedDates()).toEqual([
        { date: changeDates[1].date, locationId: "location-1" },
        { date: proposed, locationId: "location-1" },
      ]);
    });

    it("refuses accepting a date that fails a check, before anything is saved", async () => {
      validate.mockResolvedValue(failed);
      await expect(triage({ endorseIds: ["date-1"] })).rejects.toMatchObject({
        extensions: { code: ErrorCode.VALIDATION_FAILED },
      });
      expect(transaction).not.toHaveBeenCalled();
    });

    it("refuses a counter-date that fails a check", async () => {
      validate.mockResolvedValue(failed);
      await expect(triage({ newDates: [{ date: proposed }] })).rejects.toMatchObject({
        extensions: { code: ErrorCode.VALIDATION_FAILED },
      });
      expect(suggestedDates()).toEqual([{ date: proposed, locationId: "location-1" }]);
      expect(transaction).not.toHaveBeenCalled();
    });

    it("does not check anything when the away team only rejects dates", async () => {
      await expect(triage({ rejectIds: ["date-1"] })).rejects.toThrow(CHECKS_PASSED);
      expect(validate).not.toHaveBeenCalled();
    });

    it("does not let the home team reject or accept dates", async () => {
      await expect(triage({ rejectIds: ["date-1"] }, ["club-home"])).rejects.toMatchObject({
        extensions: { code: ErrorCode.PERMISSION_DENIED },
      });
      expect(transaction).not.toHaveBeenCalled();
    });
  });

  describe("finalize", () => {
    const finalize = (date: Date | null = changeDates[0].date) => {
      jest.spyOn(EncounterChangeDate, "findByPk").mockResolvedValue({
        ...changeDates[0],
        date,
        status: ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED,
        proposedBy: ChangeEncounterParty.HOME,
        encounterChange: encounterChange(),
      } as unknown as EncounterChangeDate);
      return service.finalize(userWith(["club-home"]), { encounterChangeDateId: "date-1" });
    };

    it("checks the confirmed date with its own hall", async () => {
      await expect(finalize()).rejects.toThrow(CHECKS_PASSED);
      expect(suggestedDates()).toEqual([{ date: changeDates[0].date, locationId: "location-2" }]);
    });

    it("refuses a proposal without a date", async () => {
      await expect(finalize(null)).rejects.toMatchObject({
        extensions: { code: ErrorCode.INVALID_STATE },
      });
      expect(validate).not.toHaveBeenCalled();
      expect(transaction).not.toHaveBeenCalled();
    });

    it("refuses confirming a date that fails a check, such as a date in the past", async () => {
      validate.mockResolvedValue(failed);
      await expect(finalize()).rejects.toMatchObject({
        extensions: { code: ErrorCode.VALIDATION_FAILED, errors: failed.errors },
      });
      expect(transaction).not.toHaveBeenCalled();
    });
  });
});

/**
 * A full hall blocks a move (BAD-464). The rule check refuses a proposed or
 * accepted date in a full slot (VALIDATION_FAILED). Pending proposals do not
 * reserve a place, so two proposals can compete for the last free place: the
 * confirm step locks the hall and counts again inside its transaction, so the
 * second confirmation is refused.
 */
describe("EncounterChangeService full hall (BAD-464)", () => {
  let service: EncounterChangeService;
  let validate: jest.Mock;
  let locationCapacityErrors: jest.Mock;
  let query: jest.Mock;
  let tx: { commit: jest.Mock; rollback: jest.Mock };
  let encounter: {
    id: string;
    date: Date;
    locationId: string;
    save: jest.Mock;
    getHome: jest.Mock;
    getAway: jest.Mock;
    getDrawCompetition: jest.Mock;
  };

  const newDate = at("2027-02-27T19:00:00.000Z");
  const full = [
    {
      message: "all.competition.change-encounter.errors.location-not-free",
      params: { locationName: "Test Sporthal", availableCourts: 4, conflictingEncounters: 3 },
    },
  ];

  const homeUser = {
    id: "user-1",
    hasAnyPermission: jest.fn(async (perms: string[]) =>
      perms.includes("club-home_change:encounter")
    ),
  } as unknown as Player;
  const awayUser = {
    id: "user-2",
    hasAnyPermission: jest.fn(async (perms: string[]) =>
      perms.includes("club-away_change:encounter")
    ),
  } as unknown as Player;

  const changeDate = (locationId: string | null = "location-2") => {
    const date = {
      id: "date-1",
      date: newDate,
      locationId,
      status: ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED,
      proposedBy: ChangeEncounterParty.HOME,
      save: jest.fn().mockResolvedValue(undefined),
      encounterChange: {
        id: "change-1",
        encounterId: "encounter-1",
        encounter,
        getDates: jest.fn().mockResolvedValue([]),
      },
    };
    jest
      .spyOn(EncounterChangeDate, "findByPk")
      .mockResolvedValue(date as unknown as EncounterChangeDate);
    return date;
  };

  const finalize = () => service.finalize(homeUser, { encounterChangeDateId: "date-1" } as never);

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick"] }).setSystemTime(at("2027-01-15T12:00:00.000Z"));
    encounter = {
      id: "encounter-1",
      date: at("2027-02-13T19:00:00.000Z"),
      locationId: "location-1",
      save: jest.fn().mockResolvedValue(undefined),
      getHome: jest.fn().mockResolvedValue({ clubId: "club-home" }),
      getAway: jest.fn().mockResolvedValue({ clubId: "club-away" }),
      getDrawCompetition: jest.fn().mockResolvedValue({ subEventCompetition: { eventId: "e" } }),
    };
    tx = { commit: jest.fn(), rollback: jest.fn() };
    query = jest.fn().mockResolvedValue([[], undefined]);
    validate = jest.fn().mockResolvedValue({ valid: true, errors: [] });
    locationCapacityErrors = jest.fn().mockResolvedValue([]);
    service = new EncounterChangeService(
      {
        transaction: jest.fn().mockResolvedValue(tx),
        query,
        getDialect: () => "postgres",
      } as never,
      { add: jest.fn().mockResolvedValue(undefined) } as never,
      { notifyEncounterChangeFinished: jest.fn(), notifyEncounterChange: jest.fn() } as never,
      { validate, locationCapacityErrors } as never
    );
    jest.spyOn(AdminSetting, "findOne").mockResolvedValue(switchedOn as AdminSetting);
    jest
      .spyOn(EventCompetition, "findByPk")
      .mockResolvedValue({ season: 2026 } as EventCompetition);
    jest
      .spyOn(EncounterCompetition, "findByPk")
      .mockResolvedValue(encounter as unknown as EncounterCompetition);
    jest.spyOn(Logging, "create").mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe("finalize", () => {
    it("locks the hall, then counts again inside the transaction before moving the encounter", async () => {
      changeDate();

      await finalize();

      expect(query).toHaveBeenCalledWith("SELECT pg_advisory_xact_lock(hashtext(:key))", {
        replacements: { key: "encounter-location:location-2" },
        transaction: tx,
      });
      expect(locationCapacityErrors).toHaveBeenCalledWith(
        { encounterId: "encounter-1", date: newDate, locationId: "location-2", season: 2026 },
        tx
      );
      expect(query.mock.invocationCallOrder[0]).toBeLessThan(
        locationCapacityErrors.mock.invocationCallOrder[0]
      );
      expect(locationCapacityErrors.mock.invocationCallOrder[0]).toBeLessThan(
        encounter.save.mock.invocationCallOrder[0]
      );
      expect(encounter.date).toEqual(newDate);
      expect(tx.commit).toHaveBeenCalled();
    });

    it("uses the encounter's hall when the date has none", async () => {
      changeDate(null);

      await finalize();

      expect(query).toHaveBeenCalledWith(expect.any(String), {
        replacements: { key: "encounter-location:location-1" },
        transaction: tx,
      });
      expect(locationCapacityErrors).toHaveBeenCalledWith(
        expect.objectContaining({ locationId: "location-1" }),
        tx
      );
    });

    it("refuses the second of two confirmations for the last free place", async () => {
      // The first confirmation finds room; when the second one gets the lock the
      // first has committed, so the slot is full.
      locationCapacityErrors.mockResolvedValueOnce([]).mockResolvedValueOnce(full);

      const first = changeDate();
      await finalize();
      expect(first.status).toBe(ChangeEncounterDateStatus.ACCEPTED);
      expect(tx.commit).toHaveBeenCalledTimes(1);

      // Another encounter, confirmed for the same slot
      encounter = { ...encounter, id: "encounter-2", save: jest.fn() };
      const second = changeDate();
      await expect(finalize()).rejects.toMatchObject({
        extensions: { code: ErrorCode.VALIDATION_FAILED, errors: full },
      });

      expect(second.save).not.toHaveBeenCalled();
      expect(second.status).toBe(ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED);
      expect(encounter.save).not.toHaveBeenCalled();
      expect(tx.rollback).toHaveBeenCalledTimes(1);
      expect(tx.commit).toHaveBeenCalledTimes(1);
    });

    it("skips the lock on a database other than Postgres", async () => {
      service = new EncounterChangeService(
        {
          transaction: jest.fn().mockResolvedValue(tx),
          query,
          getDialect: () => "sqlite",
        } as never,
        { add: jest.fn().mockResolvedValue(undefined) } as never,
        { notifyEncounterChangeFinished: jest.fn() } as never,
        { validate, locationCapacityErrors } as never
      );
      changeDate();

      await finalize();

      expect(query).not.toHaveBeenCalled();
      expect(locationCapacityErrors).toHaveBeenCalled();
    });
  });

  describe("triage", () => {
    it("refuses accepting a date whose slot filled up since it was proposed", async () => {
      jest.spyOn(EncounterChange, "findByPk").mockResolvedValue({
        id: "change-1",
        encounterId: "encounter-1",
        encounter,
        getDates: jest
          .fn()
          .mockResolvedValue([{ id: "date-1", date: newDate, locationId: "location-2" }]),
      } as unknown as EncounterChange);
      const transaction = jest.spyOn(service["_sequelize"], "transaction");
      locationCapacityErrors.mockResolvedValue(full);

      await expect(
        service.triage(awayUser, { encounterChangeId: "change-1", endorseIds: ["date-1"] })
      ).rejects.toMatchObject({
        extensions: { code: ErrorCode.VALIDATION_FAILED, errors: full },
      });

      expect(locationCapacityErrors).toHaveBeenCalledWith(
        { encounterId: "encounter-1", date: newDate, locationId: "location-2", season: 2026 },
        undefined
      );
      expect(transaction).not.toHaveBeenCalled();
    });
  });
});

/**
 * Rule warnings reach the club (BAD-463). A move that leaves the home and away
 * encounter in the same half is allowed with a warning (C320 art. 28§4; BV
 * S5-V4: clubs swap two encounters one by one). The same goes for the other
 * warnings, such as a start outside the hours (BAD-496). Proposing, accepting
 * and confirming a date return those warnings and still save the move. The
 * halves rule itself, including the swap, is tested in semester.rule.spec.ts.
 */
describe("EncounterChangeService returns the rule warnings (BAD-463)", () => {
  let service: EncounterChangeService;
  let validate: jest.Mock;
  let tx: { commit: jest.Mock; rollback: jest.Mock };
  let encounter: {
    id: string;
    date: Date;
    locationId: string;
    save: jest.Mock;
    getHome: jest.Mock;
    getAway: jest.Mock;
    getDrawCompetition: jest.Mock;
  };

  const newDate = at("2027-02-27T19:00:00.000Z");
  const sameHalf = [
    {
      message: "all.competition.change-encounter.errors.same-semester-date",
      params: {
        encounterId: "encounter-1",
        date: newDate,
        currentSemester: "first",
        suggestedSemester: "second",
        teamName: "Team A",
      },
    },
  ];

  const userWith = (club: string) =>
    ({
      id: "user-1",
      hasAnyPermission: jest.fn(async (perms: string[]) =>
        perms.includes(`${club}_change:encounter`)
      ),
    }) as unknown as Player;

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ["nextTick"] }).setSystemTime(at("2027-01-15T12:00:00.000Z"));
    encounter = {
      id: "encounter-1",
      date: at("2026-11-14T19:00:00.000Z"),
      locationId: "location-1",
      save: jest.fn().mockResolvedValue(undefined),
      getHome: jest.fn().mockResolvedValue({ clubId: "club-home" }),
      getAway: jest.fn().mockResolvedValue({ clubId: "club-away" }),
      getDrawCompetition: jest.fn().mockResolvedValue({ subEventCompetition: { eventId: "e" } }),
    };
    tx = { commit: jest.fn(), rollback: jest.fn() };
    validate = jest.fn().mockResolvedValue({ valid: true, errors: [], warnings: sameHalf });
    service = new EncounterChangeService(
      {
        transaction: jest.fn().mockResolvedValue(tx),
        query: jest.fn().mockResolvedValue([[], undefined]),
        getDialect: () => "postgres",
      } as never,
      { add: jest.fn().mockResolvedValue(undefined) } as never,
      { notifyEncounterChangeFinished: jest.fn(), notifyEncounterChange: jest.fn() } as never,
      { validate, locationCapacityErrors: jest.fn().mockResolvedValue([]) } as never
    );
    jest.spyOn(AdminSetting, "findOne").mockResolvedValue(switchedOn as AdminSetting);
    jest
      .spyOn(EventCompetition, "findByPk")
      .mockResolvedValue({ season: 2026 } as EventCompetition);
    jest
      .spyOn(EncounterCompetition, "findByPk")
      .mockResolvedValue(encounter as unknown as EncounterCompetition);
    jest.spyOn(Logging, "create").mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("propose saves a date that leaves both encounters in one half and returns the warning", async () => {
    jest.spyOn(EncounterChange, "findOne").mockResolvedValue(null);
    const change = {
      id: "change-1",
      getDates: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    };
    jest.spyOn(EncounterChange, "create").mockResolvedValue(change as never);
    const createDate = jest.spyOn(EncounterChangeDate, "create").mockResolvedValue({} as never);

    const result = await service.propose(userWith("club-home"), {
      encounterId: "encounter-1",
      dates: [{ date: newDate }],
    } as never);

    expect(createDate).toHaveBeenCalledTimes(1);
    expect(tx.commit).toHaveBeenCalled();
    expect(result.warnings).toEqual(sameHalf);
  });

  it("propose returns no warnings when the rules give none", async () => {
    validate.mockResolvedValue({ valid: true, errors: [] });
    jest.spyOn(EncounterChange, "findOne").mockResolvedValue(null);
    jest.spyOn(EncounterChange, "create").mockResolvedValue({
      id: "change-1",
      getDates: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    } as never);
    jest.spyOn(EncounterChangeDate, "create").mockResolvedValue({} as never);

    const result = await service.propose(userWith("club-home"), {
      encounterId: "encounter-1",
      dates: [{ date: newDate }],
    } as never);

    expect(result.warnings).toEqual([]);
  });

  describe("triage", () => {
    const pending = () => ({
      id: "date-1",
      date: newDate,
      locationId: null,
      status: ChangeEncounterDateStatus.PENDING,
      save: jest.fn().mockResolvedValue(undefined),
    });

    const mockChange = (dates: ReturnType<typeof pending>[]) =>
      jest.spyOn(EncounterChange, "findByPk").mockResolvedValue({
        id: "change-1",
        encounterId: "encounter-1",
        encounter,
        getDates: jest.fn().mockResolvedValue(dates),
        save: jest.fn().mockResolvedValue(undefined),
      } as unknown as EncounterChange);

    it("accepting a date that leaves both encounters in one half goes through with the warning", async () => {
      const date = pending();
      mockChange([date]);

      const result = await service.triage(userWith("club-away"), {
        encounterChangeId: "change-1",
        endorseIds: ["date-1"],
      });

      expect(date.status).toBe(ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED);
      expect(tx.commit).toHaveBeenCalled();
      expect(result.warnings).toEqual(sameHalf);
    });

    it("only rejecting dates checks nothing and returns no warnings", async () => {
      const date = pending();
      mockChange([date]);

      const result = await service.triage(userWith("club-away"), {
        encounterChangeId: "change-1",
        rejectIds: ["date-1"],
      });

      expect(validate).not.toHaveBeenCalled();
      expect(date.status).toBe(ChangeEncounterDateStatus.REJECTED);
      expect(result.warnings).toEqual([]);
    });
  });

  it("finalize moves the encounter and returns the warning", async () => {
    jest.spyOn(EncounterChangeDate, "findByPk").mockResolvedValue({
      id: "date-1",
      date: newDate,
      locationId: null,
      status: ChangeEncounterDateStatus.TENTATIVELY_ACCEPTED,
      proposedBy: ChangeEncounterParty.HOME,
      save: jest.fn().mockResolvedValue(undefined),
      encounterChange: {
        id: "change-1",
        encounterId: "encounter-1",
        encounter,
        getDates: jest.fn().mockResolvedValue([]),
      },
    } as unknown as EncounterChangeDate);

    const result = await service.finalize(userWith("club-home"), {
      encounterChangeDateId: "date-1",
    } as never);

    expect(encounter.date).toEqual(newDate);
    expect(tx.commit).toHaveBeenCalled();
    expect(result.warnings).toEqual(sameHalf);
  });

  it("propose does not warn about a blocked day the encounter is leaving", async () => {
    // The encounter's current date is on a day the event blocks; the proposed
    // date is not. Runs the real exception rule over the dates the service sends.
    const blockedToday = {
      name: "Blocked",
      start: at("2026-11-13T23:00:00.000Z"),
      end: at("2026-11-13T23:00:00.000Z"),
      allowCompetition: false,
    };
    validate.mockImplementation(
      async ({ suggestedDates }: { suggestedDates: { date: Date; locationId: string }[] }) =>
        new ExceptionRule().validate({
          encounter,
          draw: { subEventCompetition: { eventCompetition: { infoEvents: [blockedToday] } } },
          suggestedDates,
        } as never)
    );
    jest.spyOn(EncounterChange, "findOne").mockResolvedValue(null);
    jest.spyOn(EncounterChange, "create").mockResolvedValue({
      id: "change-1",
      getDates: jest.fn().mockResolvedValue([]),
      save: jest.fn().mockResolvedValue(undefined),
    } as never);
    jest.spyOn(EncounterChangeDate, "create").mockResolvedValue({} as never);

    const result = await service.propose(userWith("club-home"), {
      encounterId: "encounter-1",
      dates: [{ date: newDate }],
    } as never);

    expect(tx.commit).toHaveBeenCalled();
    expect(result.warnings).toEqual([]);
  });
});

describe("EncounterChangeService.hallCapacity (BAD-464)", () => {
  const ENCOUNTER = "4c0d7f62-1f0b-4b8e-9d1c-5a2e7b3f9c11";
  let service: EncounterChangeService;
  let hallCapacity: jest.Mock;
  const from = at("2026-11-01T00:00:00.000Z");
  const to = at("2026-12-31T23:00:00.000Z");
  const encounter = {
    id: ENCOUNTER,
    date: at("2026-11-14T19:00:00.000Z"),
    locationId: "shared-hall",
    home: { clubId: "club-home" },
    getDrawCompetition: jest.fn().mockResolvedValue({ subEventCompetition: { eventId: "e" } }),
  };

  beforeEach(() => {
    hallCapacity = jest.fn().mockResolvedValue([{ locationId: "hall-1", slots: [] }]);
    service = new EncounterChangeService(
      {} as never,
      {} as never,
      {} as never,
      { hallCapacity } as never
    );
    jest
      .spyOn(EncounterCompetition, "findByPk")
      .mockResolvedValue(encounter as unknown as EncounterCompetition);
    jest
      .spyOn(EventCompetition, "findByPk")
      .mockResolvedValue({ season: 2026 } as EventCompetition);
    jest
      .spyOn(Location, "findAll")
      .mockResolvedValue([{ id: "hall-1" }, { id: "hall-2" }] as Location[]);
  });
  afterEach(() => jest.restoreAllMocks());

  it("reads the home club's halls and the encounter's own hall for the event's season", async () => {
    const result = await service.hallCapacity({ encounterId: ENCOUNTER, from, to });

    expect(Location.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: { clubId: "club-home" } })
    );
    expect(hallCapacity).toHaveBeenCalledWith({
      locationIds: ["shared-hall", "hall-1", "hall-2"],
      season: 2026,
      from,
      to,
    });
    expect(result).toEqual([{ locationId: "hall-1", slots: [] }]);
  });

  it("refuses an unknown encounter", async () => {
    jest.spyOn(EncounterCompetition, "findByPk").mockResolvedValue(null);
    await expect(service.hallCapacity({ encounterId: ENCOUNTER, from, to })).rejects.toMatchObject({
      extensions: { code: ErrorCode.ENCOUNTER_NOT_FOUND },
    });
  });

  it("refuses a range that ends before it starts", async () => {
    await expect(
      service.hallCapacity({ encounterId: ENCOUNTER, from: to, to: from })
    ).rejects.toMatchObject({ extensions: { code: ErrorCode.BAD_USER_INPUT } });
    expect(hallCapacity).not.toHaveBeenCalled();
  });

  it("refuses an encounter id that is not a UUID before reading anything", async () => {
    await expect(
      service.hallCapacity({ encounterId: "not-a-uuid", from, to })
    ).rejects.toMatchObject({ extensions: { code: ErrorCode.BAD_USER_INPUT } });
    expect(EncounterCompetition.findByPk).not.toHaveBeenCalled();
  });

  it("only reads the dates of the competition season, which propose accepts", async () => {
    // Season 2026 runs from 1 September 2026 to 30 April 2027, Brussels days.
    await service.hallCapacity({
      encounterId: ENCOUNTER,
      from: at("2026-08-01T00:00:00.000Z"),
      to: at("2027-06-30T00:00:00.000Z"),
    });

    expect(hallCapacity).toHaveBeenCalledWith(
      expect.objectContaining({
        from: at("2026-08-31T22:00:00.000Z"),
        to: at("2027-04-30T21:59:59.999Z"),
      })
    );
  });

  it("returns nothing for a range outside the competition season", async () => {
    const result = await service.hallCapacity({
      encounterId: ENCOUNTER,
      from: at("2027-05-01T00:00:00.000Z"),
      to: at("2027-06-30T00:00:00.000Z"),
    });

    expect(result).toEqual([]);
    expect(hallCapacity).not.toHaveBeenCalled();
  });
});

// The season logic no longer depends on the server timezone (BAD-391).
alsoRunInTimezone(__filename, "UTC");
