# GraphQL Contract: Encounter Change Mutations & Types

**Feature**: `037-encounter-multi-date-proposals`
**Files**:

- `packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts`
- `packages/backend-graphql/src/resolvers/event/competition/encounter.resolver.ts`
- `packages/backend-competition/change-encounter/src/models/hall-capacity.model.ts`

---

## Schema (after this feature)

Equivalent SDL view of the code-first definitions:

```graphql
# --- Enums ---

enum ChangeEncounterParty {
  HOME
  AWAY
}

enum ChangeEncounterDateStatus {
  PENDING
  TENTATIVELY_ACCEPTED
  ACCEPTED
  REJECTED
  RESOLVED
}

# The competition that plays in a week (C320 art. 26§6, BAD-498).
enum WeekCompetition {
  MIXED
  MEN_WOMEN
}

# --- Modified types ---

type EncounterChange {
  id: ID!
  encounterId: ID
  # removed: accepted: Boolean
  lastActionBy: String!        # ChangeEncounterParty value
  lastActionAt: DateTime!
  dates: [EncounterChangeDate]
  createdAt: DateTime
  updatedAt: DateTime
}

type EncounterChangeDate {
  id: ID!
  encounterChangeId: ID
  date: DateTime
  locationId: ID
  location: Location
  availabilityHome: String     # POSSIBLE | NOT_POSSIBLE (computed at read, not stored)
  availabilityAway: String
  # removed: selected: Boolean
  proposedBy: String!          # ChangeEncounterParty value
  status: String!              # ChangeEncounterDateStatus value
  createdAt: DateTime
  updatedAt: DateTime
}

extend type EncounterCompetition {
  """
  Per-viewer derived status. Null when no active change request exists.
  Values: PROPOSAL_SENT | ACTION_REQUIRED | REJECTED_WAITING | MOVED
  """
  changeStatus: String
}

# --- Inputs ---

input ProposedDateInput {
  date: DateTime!
  locationId: ID
}

input ProposeEncounterChangeDatesInput {
  encounterId: ID!
  dates: [ProposedDateInput!]!
}

input TriageEncounterChangeInput {
  encounterChangeId: ID!
  endorseIds: [ID!]              # PENDING → TENTATIVELY_ACCEPTED
  rejectIds: [ID!]               # PENDING | TENTATIVELY_ACCEPTED → REJECTED
  newDates: [ProposedDateInput!] # new AWAY-proposed dates
}

input FinalizeEncounterChangeInput {
  encounterChangeDateId: ID!     # must be TENTATIVELY_ACCEPTED or proposedBy=AWAY
}

# --- Result types ---

# warnings: the change-encounter rule warnings for the dates of this step
# (BAD-463), the same type as the warnings of
# EncounterCompetition.validateEncounter. Propose returns
# them for the proposed dates, triage for the accepted and counter-proposed
# dates, finalize for the confirmed date. A warning, such as both encounters
# against the same club in one half or a start outside the usual hours, does
# not stop the step. Empty when there are none, or when triage only rejects.

type ProposeEncounterChangeDatesResult {
  encounterChange: EncounterChange!
  warnings: [EncounterValidationError!]!
}

type TriageEncounterChangeResult {
  encounterChange: EncounterChange!
  warnings: [EncounterValidationError!]!
}

type FinalizeEncounterChangeResult {
  encounter: EncounterCompetition!
  encounterChange: EncounterChange!
  warnings: [EncounterValidationError!]!
}

# Free places per time slot of a hall (BAD-464).
type HallCapacitySlot {
  date: DateTime! # start of the slot
  startTime: String! # Brussels, HH:mm
  endTime: String # Brussels, HH:mm
  courts: Int
  capacity: Int # floor(courts / 2); null: no limit is checked
  planned: Int!
  free: Int # max(capacity - planned, 0); null when capacity is null
}

type HallCapacity {
  locationId: ID!
  locationName: String
  slots: [HallCapacitySlot!]!
}

# The competition calendar of a season (BAD-498).
type CompetitionWeek {
  year: Int! # ISO week-numbering year
  week: Int! # ISO week
  start: String! # the Monday, YYYY-MM-DD
  competition: WeekCompetition!
}

type CompetitionHolidayDate {
  date: String! # YYYY-MM-DD
  holiday: String! # kebab-case code, used as a translation key; see below
}

type CompetitionCalendar {
  season: Int!
  encounterCompetition: WeekCompetition # null without an encounter, or when the week split does not apply
  weeks: [CompetitionWeek!]!
  holidays: [CompetitionHolidayDate!]!
}

# --- Queries ---

extend type Query {
  """
  The free places per time slot and date in the halls the encounter can move
  to: the home club's halls and the encounter's own hall. For both clubs of
  the encounter (change:encounter) and change-any:encounter.
  """
  encounterHallCapacity(
    encounterId: ID!
    from: DateTime!
    to: DateTime!
  ): [HallCapacity!]!

  """
  The competition weeks and holidays of a season. With an encounter, the
  season is the encounter's and encounterCompetition tells which weeks are
  its own. Public.
  """
  competitionCalendar(season: Int, encounterId: ID): CompetitionCalendar!
}

# --- Mutations ---

extend type Mutation {
  """
  Append one or more candidate dates to the encounter's change request.
  Either party (HOME or AWAY) with change:encounter permission may call this.
  Dates are appended; existing dates in other states are never removed.
  """
  proposeEncounterChangeDates(
    input: ProposeEncounterChangeDatesInput!
  ): ProposeEncounterChangeDatesResult!

  """
  Away team submits a combined triage: endorse dates, reject dates, and/or
  add counter-offer dates — all in one atomic action.
  Only the AWAY party may call this.
  """
  triageEncounterChange(
    input: TriageEncounterChangeInput!
  ): TriageEncounterChangeResult!

  """
  Home team selects one endorsed date to officially move the encounter.
  Only the HOME party may call this. Runs full validation before writing.
  """
  finalizeEncounterChange(
    input: FinalizeEncounterChangeInput!
  ): FinalizeEncounterChangeResult!

  """
  @deprecated — use proposeEncounterChangeDates / triageEncounterChange /
  finalizeEncounterChange. Kept during frontend migration.
  """
  addChangeEncounter(...): EncounterChange
}
```

---

## Breaking Changes

| Field                               | Old       | New                       |
| ----------------------------------- | --------- | ------------------------- |
| `EncounterChange.accepted`          | `Boolean` | **Removed**               |
| `EncounterChangeDate.selected`      | `Boolean` | **Removed**               |
| `EncounterChange.lastActionBy`      | missing   | `String!` (added)         |
| `EncounterChange.lastActionAt`      | missing   | `DateTime!` (added)       |
| `EncounterChangeDate.proposedBy`    | missing   | `String!` (added)         |
| `EncounterChangeDate.status`        | missing   | `String!` (added)         |
| `EncounterCompetition.changeStatus` | missing   | `String` (added, derived) |

Frontend must drop reads of `accepted`/`selected` and adopt `status`/`lastActionBy`.

---

## `proposeEncounterChangeDates` Behavior

1. Resolve actor party — HOME if `user.hasAnyPermission([homeClubId + '_change:encounter'])`, else AWAY
2. Reject when the moving window is closed → `DEADLINE_PASSED` (BAD-423). One window for all competitions, the `movingEncounters` admin setting: open while its switch (`enabled`) is on, or from `startDate` 00:00 up to and including `endDate` 23:59, Brussels time; closed without the setting. `extensions.opensAt` / `extensions.closesAt` are ISO instants or `null`, like `ENROLLMENT_CLOSED`. The per-competition deadlines (`changeOpenDate`, `changeCloseDatePeriod1/2`, `changeCloseRequestDatePeriod1/2`) are no longer read; the fields stay in the API for now.
3. Reject any date outside Sep 1 – Apr 30 of the competition season → `DATE_OUT_OF_SEASON`
4. Run `EncounterValidationService.validate()` on the proposed dates → `VALIDATION_FAILED` (BAD-466). Only rule errors refuse: a date in the past, a blocked date, no time slot in the hall (or a hall closure), a full slot in the hall (BAD-464). Halves are warnings, and so is a start time outside the hours of C320 art. 70 (`all.competition.change-encounter.errors.start-hour`, BAD-496): 19:00–21:00 Monday to Friday, 09:00–21:00 Saturday and Sunday, Brussels time, both ends included; params `date`, `startTime`, `dayOfWeek`, `from`, `to`. Whether it should refuse is still open with Badminton Vlaanderen. A slot holds floor(courts / 2) encounters (C320: 2 courts per encounter), counted per time slot of the hall's availability: the encounters with that hall at exactly that date and time, plus the moved one, which never counts itself. Pending proposals do not reserve a place, so two encounters in full slots cannot swap places through proposals; Badminton Vlaanderen does that with `adminChangeEncounterDate`. A slot without a number of courts is not counted. Switching `LocationRule` off in the rules table also switches off the recount at triage and finalize. One failing date refuses the whole call. A date without a `locationId` is checked against the encounter's hall.
5. Reject dates already present in a non-REJECTED status → `DUPLICATE_DATE`
6. INSERT `EncounterChangeDate` rows: `status=PENDING`, `proposedBy=<party>`
7. UPDATE `EncounterChange.lastActionBy/lastActionAt`
8. Notify opposing team captain (single notification)

## `triageEncounterChange` Behavior

1. Verify actor is AWAY party — else `PERMISSION_DENIED`
2. Reject when the moving window is closed → `DEADLINE_PASSED`, as in propose
3. Load `EncounterChange` + dates
4. Run `EncounterValidationService.validate()` on the dates in `endorseIds` and `newDates` together, with the same refusals as propose → `VALIDATION_FAILED` (BAD-466). A triage that only rejects dates runs no checks. The halls of the accepted dates are counted again straight from the database, so a date whose slot filled up since it was proposed is refused (`location-not-free`). The checks run before the status checks, so endorsing a date that fails a check returns `VALIDATION_FAILED` even when it is no longer `PENDING`.
5. In transaction:
   - `endorseIds` → `TENTATIVELY_ACCEPTED` (source must be `PENDING`)
   - `rejectIds` → `REJECTED` (source must be `PENDING` or `TENTATIVELY_ACCEPTED`)
   - `newDates` → INSERT with `status=PENDING`, `proposedBy=AWAY`
   - UPDATE `lastActionBy=AWAY`, `lastActionAt=NOW()`
6. Single notification to home team captain

**Who may reject or withdraw (decided in BAD-466):** only the away team rejects dates, through this mutation. The home team cannot reject the away team's counter-dates or withdraw its own proposal: it confirms one date with `finalizeEncounterChange`, or proposes new dates.

## `finalizeEncounterChange` Behavior

1. Verify actor is HOME party — else `PERMISSION_DENIED`
2. Load date — must be `TENTATIVELY_ACCEPTED` or `proposedBy=AWAY` — else `DATE_NOT_ENDORSED`
3. Reject when the moving window is closed → `DEADLINE_PASSED`, as in propose
4. Run `EncounterValidationService.validate()` on the chosen date, with the same refusals as propose → `VALIDATION_FAILED`. A date row without a date → `INVALID_STATE`. The same checks already ran when the date was proposed and accepted (BAD-466); they run again because the hall or blocked dates can change in between.
5. In transaction:
   - Lock the hall of the chosen date (the date's `locationId`, else the encounter's) for the rest of the transaction, so confirmations for the same hall run one after the other, then count its slot again → `VALIDATION_FAILED` with `location-not-free` when it is full (BAD-464). Of two proposals competing for the last free place, the second confirmation is refused.
   - Selected date → `ACCEPTED`
   - All sibling `PENDING`/`TENTATIVELY_ACCEPTED` → `RESOLVED`; `REJECTED` siblings unchanged
   - `encounter.date = proposedDate`
   - Set `encounter.originalDate` if not already set
   - Update `encounter.locationId` if date carries one
   - Enqueue sync job
6. Notify both parties

**Badminton Vlaanderen's direct move** (`adminChangeEncounterDate`, needs `change-any:encounter`) does not check the moving window and sends no notification: Badminton Vlaanderen contacts the clubs itself (S5-V18, BAD-423).

## `encounterHallCapacity` Behavior

Clients show per time slot how many more encounters fit before a club proposes a date (BAD-464, BAD-498).

1. Who may read it: `change:encounter` for the home or the away club of the encounter, or `change-any:encounter`; the same callers that may propose a date. Anonymous → `UNAUTHENTICATED`, others → `PERMISSION_DENIED`.
2. An `encounterId` that is not a UUID, or `to` before `from` → `BAD_USER_INPUT`. An unknown encounter → `ENCOUNTER_NOT_FOUND`.
3. The halls are the home club's halls plus the encounter's own hall, with their availability of the event's season. Halls without an availability for that season are left out. The range is limited to the days of the competition season (1 September – 30 April, Brussels days), the dates propose accepts; a range outside it gives an empty list.
4. One entry per date and time slot the club entered, with the start between `from` and `to`, sorted by date. The slot lookup and the counting are the full-hall check's (`LocationRule`): Brussels weekday and start time, a date on a hall closure (an availability exception) has no slot and is left out, a slot holds floor(courts / 2) encounters, and every encounter with that hall at exactly that start counts. Pending proposals do not count, as in the check.
5. `capacity` and `free` are `null` for a slot without a number of courts, and for every slot when `LocationRule` is switched off in the rules table: then no limit is checked when a date is proposed either. `free` is never below 0.
6. The halls and the encounters are read once for the whole range.

## `competitionCalendar` Behavior

The calendar where a club picks a new date colours the weeks of the mixed and of the men's and women's competition, asks to confirm a date in the other competition's week, and marks the holidays (BAD-498). The rules stay in the season module, so the client does not copy them.

1. Public: it holds no personal data, so anyone may read it.
2. Give a `season`, an `encounterId`, or both. With an encounter, the season is the event's season, or the season of the encounter date (switching on 1 July, Brussels) when the encounter has no event (`seasonOfEncounter`); a `season` argument is then ignored. Without both → `BAD_USER_INPUT` (`extensions.field: "season"`).
3. The season must be a whole year from 1000 to 9998, so every date fits `YYYY-MM-DD` (`isCalendarSeason`); otherwise → `BAD_USER_INPUT` (`extensions.field: "season"`). An `encounterId` that is not a UUID → `BAD_USER_INPUT`. An unknown encounter → `ENCOUNTER_NOT_FOUND`.
4. `weeks`: every ISO week from the week of 1 September up to the week of 30 April, each with its Monday and the competition that plays in it (`competitionWeeks`, C320 art. 26§6).
5. `encounterCompetition`: the encounter's own competition, `MIXED` for a mixed sub-event and `MEN_WOMEN` for a men's or women's one. `null` without an encounter, and for national events and events without a level: the week split applies to provincial and league events only (BAD-465).
6. `holidays`: the public holidays and holiday eves in the season (`competitionHolidays`). Competition is allowed on them, but most halls are closed. `holiday` is a kebab-case code (`armistice`, `christmas-eve`, `christmas`, `new-years-eve`, `new-year`, `easter`, `easter-monday`) that clients use as a translation key, not a text to show. It is a string, not an enum, so a new code does not break older clients; a client shows nothing for a code it has no text for.
7. Forbidden and discouraged days are not in the result: clients read them from the event's info events, as before.

## `changeStatus` Derivation

```
viewer_party = HOME if user.hasAnyPermission([homeClubId + '_change:encounter'])
             = AWAY otherwise

1. No EncounterChange → null
2. Any date ACCEPTED → MOVED
3. Live dates exist (PENDING or TENTATIVELY_ACCEPTED):
     lastActionBy === viewer_party → PROPOSAL_SENT
     lastActionBy !== viewer_party → ACTION_REQUIRED
4. All dates REJECTED:
     lastActionBy === viewer_party → ACTION_REQUIRED  (they owe new dates)
     lastActionBy !== viewer_party → REJECTED_WAITING
```

---

## Error Codes

All errors use `GraphQLError` with `extensions.code` from `packages/backend-graphql/src/utils/error-codes.ts`.

| Code                 | Mutations        | Condition                                                        |
| -------------------- | ---------------- | ---------------------------------------------------------------- |
| `PERMISSION_DENIED`  | all              | Missing `change:encounter` or wrong party (home/away constraint) |
| `NOT_FOUND`          | triage, finalize | `encounterChangeId` or `encounterChangeDateId` does not exist    |
| `DEADLINE_PASSED`    | propose, triage, finalize | The moving window (`movingEncounters` admin setting) is closed. `extensions.opensAt` / `extensions.closesAt`: ISO instants or `null` |
| `DATE_OUT_OF_SEASON` | propose, triage  | Date outside Sep 1 – Apr 30                                      |
| `DUPLICATE_DATE`     | propose          | Date already exists in non-REJECTED status                       |
| `INVALID_STATE`      | triage, finalize | Endorsing/rejecting a date not in a valid source status; finalizing a date row without a date |
| `DATE_NOT_ENDORSED`  | finalize         | Date is `PENDING` — not yet endorsed by away team                |
| `VALIDATION_FAILED`  | all              | A rule error on a date: in the past (`all.competition.change-encounter.errors.past-date`), a blocked date (`exception-day`), no time slot in the hall (`location-no-timeslot`), a full slot in the hall (`location-not-free`, params `locationName`, `availableCourts`, `requiredCourts`, `conflictingEncounters`, `timeSlot`, `dayOfWeek`, `date`). `extensions.errors` lists the failed rules (`message`, `params`); the message is the first one |
| `BAD_USER_INPUT`     | encounterHallCapacity | `encounterId` is not a UUID, or `to` before `from` |
| `ENCOUNTER_NOT_FOUND` | encounterHallCapacity | The encounter does not exist |
| `BAD_USER_INPUT`     | competitionCalendar | No `season` and no `encounterId`, a season outside 1000–9998 (`extensions.field: "season"`), or an `encounterId` that is not a UUID |
| `ENCOUNTER_NOT_FOUND` | competitionCalendar | The encounter does not exist |
| `INTERNAL_ERROR`     | all              | Unexpected error; internal details must not leak                 |

---

## Sample Requests

### Propose dates

```graphql
mutation {
  proposeEncounterChangeDates(
    input: {
      encounterId: "abc123"
      dates: [{ date: "2026-11-15T14:00:00Z" }, { date: "2026-11-22T14:00:00Z" }]
    }
  ) {
    encounterChange {
      id
      lastActionBy
      dates {
        id
        date
        status
        proposedBy
      }
    }
  }
}
```

### Triage (away)

```graphql
mutation {
  triageEncounterChange(
    input: {
      encounterChangeId: "ec1"
      endorseIds: ["date1"]
      rejectIds: ["date2"]
      newDates: [{ date: "2026-12-06T14:00:00Z" }]
    }
  ) {
    encounterChange {
      lastActionBy
      dates {
        id
        date
        status
        proposedBy
      }
    }
  }
}
```

### Finalize (home)

```graphql
mutation {
  finalizeEncounterChange(input: { encounterChangeDateId: "date1" }) {
    encounter {
      id
      date
    }
    encounterChange {
      dates {
        id
        status
      }
    }
  }
}
```

### Error — wrong party

```json
{
  "data": null,
  "errors": [
    {
      "message": "Only the away team may triage this change request.",
      "extensions": { "code": "PERMISSION_DENIED" }
    }
  ]
}
```
