import { EncounterCompetition, Location } from "@badman/backend-database";
import { Op } from "sequelize";
import { EncounterValidationData } from "../../../models";
import { LocationRule } from "./location-free.rule";

// Helpers ─────────────────────────────────────────────────────────────────────

const LOCATION_ID = "loc-test-1";
const ENCOUNTER_ID = "enc-test-1";

/**
 * Build a minimal Location mock with one or two availability day slots.
 * dates/times are in Europe/Brussels local time (the rule converts UTC dates).
 */
function makeLocation(
  slots: Array<{ day: string; startTime: string; courts: number }>,
  id = LOCATION_ID
): Location {
  return {
    id,
    name: "Test Sporthal",
    availabilities: [
      {
        id: "avail-1",
        season: 2025,
        locationId: id,
        days: slots,
        exceptions: [],
      },
    ],
  } as unknown as Location;
}

function makeEncounter(date: Date, locationId = LOCATION_ID): EncounterCompetition {
  return { id: ENCOUNTER_ID, date, locationId } as unknown as EncounterCompetition;
}

function makeData(
  encounter: EncounterCompetition,
  locations: Location[],
  suggestedDates?: { date: Date; locationId: string }[]
): EncounterValidationData {
  return {
    encounter,
    locations,
    suggestedDates,
    encountersSem1: [],
    encountersSem2: [],
    draw: {} as never,
    season: 2025,
    semseter1: true,
    index: 0,
  };
}

// Oct 19 2025 is CEST (UTC+2) — 17:00 UTC = 19:00 Brussels → "sunday 19:00"
const SUNDAY_DATE = new Date("2025-10-19T17:00:00.000Z");
// Dec 27 2025 is CET (UTC+1) — 17:00 UTC = 18:00 Brussels → "saturday 18:00"
const SATURDAY_DATE = new Date("2025-12-27T17:00:00.000Z");
// Same as SUNDAY_DATE but a different week: Nov 2 (still CEST in 2025)
const SUNDAY_DATE_2 = new Date("2025-11-02T18:00:00.000Z"); // 18:00 UTC = 19:00 CET (UTC+1 from Oct 26)

// A location with Sunday 19:00 (8 courts, threshold 4) and Saturday 18:00 (4 courts, threshold 2)
const LOCATION = makeLocation([
  { day: "sunday", startTime: "19:00", courts: 8 },
  { day: "saturday", startTime: "18:00", courts: 4 },
]);

// ─────────────────────────────────────────────────────────────────────────────

describe("LocationRule", () => {
  let rule: LocationRule;

  beforeEach(() => {
    rule = new LocationRule();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ── No date change proposed ─────────────────────────────────────────────────

  describe("no suggestedDates (viewing encounter status)", () => {
    it("produces no errors or warnings when slot is within capacity", async () => {
      // 3 other encounters + this one = 4, 8 courts → 4 ≤ 4 (threshold) → ok
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue(Array(3).fill({ id: "x" }) as never);

      const result = await rule.validate(makeData(makeEncounter(SUNDAY_DATE), [LOCATION]));

      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(0);
    });

    it("produces a warning (not an error) when current slot is overcapacity", async () => {
      // 6 other encounters + this one, 8 courts → 7 > 4 (threshold) → overcapacity.
      // The encounter already sits there: shown as a warning, it blocks nothing.
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue(Array(6).fill({ id: "x" }) as never);

      const result = await rule.validate(makeData(makeEncounter(SUNDAY_DATE), [LOCATION]));

      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings![0].message).toBe(
        "all.competition.change-encounter.errors.location-not-free"
      );
    });

    it("produces an error when the encounter time has no configured slot", async () => {
      // SATURDAY_DATE doesn't match the only slot "sunday 19:00" → no slot found
      const sundayOnlyLocation = makeLocation([{ day: "sunday", startTime: "19:00", courts: 8 }]);
      jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

      const result = await rule.validate(
        makeData(makeEncounter(SATURDAY_DATE), [sundayOnlyLocation])
      );

      expect(result.errors).toHaveLength(1);
      expect(result.errors![0].message).toBe(
        "all.competition.change-encounter.errors.location-no-timeslot"
      );
    });
  });

  // ── Date change proposed / finalized ───────────────────────────────────────

  describe("with suggestedDates (proposing / finalizing a date change)", () => {
    it("does NOT check the current slot even when it is overcapacity", async () => {
      // Current slot (Sunday, 8 courts) would have 6 encounters → overcapacity
      // but since we're moving away it must be completely ignored.
      const findAll = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue(
        [] as never // proposed slot is empty
      );

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );

      // findAll called exactly once — for the proposed Saturday slot, not the current Sunday
      expect(findAll).toHaveBeenCalledTimes(1);
      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(0);
      expect(result.valid).toBe(true);
    });

    it("produces no errors when proposed slot is within capacity", async () => {
      // 0 existing at proposed Saturday + 1 (isSuggested) = 1 → 1 ≤ 2 (threshold for 4 courts) → ok
      jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );

      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(0);
    });

    // C320: an encounter needs 2 courts. A move may never put more encounters
    // in a time slot of the hall than it can hold (BAD-464, S5-V5).
    it("produces an error when the proposed slot is full", async () => {
      // 2 existing at proposed Saturday + the moved one = 3 → 3 > 2 (4 courts) → full
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue(Array(2).fill({ id: "x" }) as never);

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );

      expect(result.warnings).toHaveLength(0);
      expect(result.errors).toEqual([
        {
          message: "all.competition.change-encounter.errors.location-not-free",
          params: {
            encounterId: ENCOUNTER_ID,
            date: SATURDAY_DATE,
            locationName: "Test Sporthal",
            availableCourts: 4,
            requiredCourts: 6,
            conflictingEncounters: 3,
            timeSlot: "saturday 18:00",
            dayOfWeek: "saturday",
          },
        },
      ]);
    });

    it("accepts the last free place of a slot", async () => {
      // 1 existing + the moved one = 2 → 2 ≤ 2 (4 courts)
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue(Array(1).fill({ id: "x" }) as never);

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );

      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(0);
    });

    it("does not count a slot without a number of courts", async () => {
      const noCourts = makeLocation([{ day: "saturday", startTime: "18:00", courts: 0 }]);
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue(Array(3).fill({ id: "x" }) as never);

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [noCourts],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );

      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(0);
    });

    it("counts whole encounters: 5 courts hold 2 encounters", async () => {
      const fiveCourts = makeLocation([{ day: "saturday", startTime: "18:00", courts: 5 }]);
      const findAll = jest.spyOn(EncounterCompetition, "findAll");

      findAll.mockResolvedValue(Array(1).fill({ id: "x" }) as never);
      const two = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [fiveCourts],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );
      expect(two.errors).toHaveLength(0);

      findAll.mockResolvedValue(Array(2).fill({ id: "x" }) as never);
      const three = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [fiveCourts],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );
      expect(three.errors?.map((e) => e.message)).toEqual([
        "all.competition.change-encounter.errors.location-not-free",
      ]);
    });

    it("counts the encounters at that hall at exactly that time, never the moved one itself", async () => {
      const findAll = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

      await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );

      expect(findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { locationId: LOCATION_ID, date: SATURDAY_DATE, id: { [Op.ne]: ENCOUNTER_ID } },
        })
      );
    });

    it("checks a move to another hall at the same time", async () => {
      const otherHall = makeLocation([{ day: "sunday", startTime: "19:00", courts: 2 }], "loc-2");
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue(Array(1).fill({ id: "x" }) as never);

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION, otherHall],
          [{ date: SUNDAY_DATE, locationId: "loc-2" }]
        )
      );

      expect(result.errors?.map((e) => e.message)).toEqual([
        "all.competition.change-encounter.errors.location-not-free",
      ]);
    });

    it("checks the proposed dates of an encounter without a date", async () => {
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue(Array(2).fill({ id: "x" }) as never);

      const result = await rule.validate(
        makeData(
          { id: ENCOUNTER_ID, locationId: LOCATION_ID } as EncounterCompetition,
          [LOCATION],
          [{ date: SATURDAY_DATE, locationId: LOCATION_ID }]
        )
      );

      expect(result.errors?.map((e) => e.message)).toEqual([
        "all.competition.change-encounter.errors.location-not-free",
      ]);
    });

    it("produces an error when proposed slot has no configured timeslot", async () => {
      // Propose moving to a Sunday but location only has Saturday availability
      const saturdayOnlyLocation = makeLocation([
        { day: "saturday", startTime: "18:00", courts: 4 },
      ]);
      jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

      // Propose moving to SUNDAY_DATE_2 — but the location only has Saturday slots
      const result = await rule.validate(
        makeData(
          makeEncounter(SATURDAY_DATE),
          [saturdayOnlyLocation],
          [{ date: SUNDAY_DATE_2, locationId: LOCATION_ID }]
        )
      );

      expect(result.errors).toHaveLength(1);
      expect(result.errors![0].message).toBe(
        "all.competition.change-encounter.errors.location-no-timeslot"
      );
    });

    it("skips a proposed date that is the same as the current date and hall", async () => {
      const findAll = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION],
          [
            { date: SUNDAY_DATE, locationId: LOCATION_ID }, // same as encounter.date
          ]
        )
      );

      // Nothing to check — proposed date == current date → skipped
      expect(findAll).not.toHaveBeenCalled();
      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(0);
    });

    it("adds a warning when proposed location is not in the locations list", async () => {
      const findAll = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

      const result = await rule.validate(
        makeData(
          makeEncounter(SUNDAY_DATE),
          [LOCATION],
          [{ date: SATURDAY_DATE, locationId: "unknown-loc-id" }]
        )
      );

      expect(findAll).not.toHaveBeenCalled();
      expect(result.errors).toHaveLength(0);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings![0].message).toBe(
        "all.competition.change-encounter.errors.location-not-found"
      );
    });
  });

  describe("checkifLocationIsFree", () => {
    it("counts inside the given transaction", async () => {
      const transaction = { id: "tx" } as never;
      const findAll = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([] as never);

      await rule.checkifLocationIsFree(
        SATURDAY_DATE,
        LOCATION_ID,
        ENCOUNTER_ID,
        [LOCATION],
        true,
        transaction
      );

      expect(findAll).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
    });
  });
});
