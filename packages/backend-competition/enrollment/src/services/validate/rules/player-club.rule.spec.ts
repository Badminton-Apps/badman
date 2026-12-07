import { alsoRunInTimezone } from "../../../../../../../jest.also-run-in-timezone";
import { ClubPlayerMembership, DatabaseModule, Player } from "@badman/backend-database";
import { ClubMembershipType } from "@badman/utils";
import { ConfigModule } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { EnrollmentValidationData, EnrollmentValidationError } from "../../../models";
import { PlayerClubRule } from "./player-club.rule";

/**
 * Membership check for enrollment (C320 art. 44, C925, C950; BAD-400).
 *
 * Badminton Vlaanderen: only the transfers and loans on its own list count. It
 * enters them before the enrollment opens, with the old membership ending on
 * 30 June and the new one starting on 1 July. A loaned player plays for the
 * borrowing club only, and can be loaned to one club per season.
 *
 * Season 2026: the check moment is midday on 1 July 2026, Brussels time.
 */
const HOME = { id: "home-club", name: "Home" };
const BORROWER = { id: "borrowing-club", name: "Borrower" };

const NONE = "all.v1.entryTeamDrawer.validation.errors.player-club-none";
const OTHER = "all.v1.entryTeamDrawer.validation.errors.player-club";

const membership = (
  club: { id: string },
  start: string,
  options: { end?: string; confirmed?: boolean; type?: ClubMembershipType } = {}
): ClubPlayerMembership =>
  new ClubPlayerMembership({
    clubId: club.id,
    playerId: "player-1",
    start: new Date(start),
    end: options.end ? new Date(options.end) : undefined,
    confirmed: options.confirmed ?? true,
    membershipType: options.type ?? ClubMembershipType.NORMAL,
  } as ClubPlayerMembership);

const SINCE_2020 = "2020-07-01T00:00:00.000+02:00";
const JULY_2026 = "2026-07-01T00:00:00.000+02:00";
const END_OF_JUNE_2026 = "2026-06-30T23:59:59.999+02:00";
const END_OF_JUNE_2027 = "2027-06-30T23:59:59.999+02:00";

describe("PlayerClubRule", () => {
  let module: TestingModule;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [DatabaseModule, ConfigModule.forRoot({ envFilePath: ".env.test" })],
    }).compile();
  });

  afterAll(async () => module?.close());
  afterEach(() => jest.restoreAllMocks());

  const validate = async (
    club: { id: string; name: string },
    memberships: ClubPlayerMembership[],
    options: {
      role?: "basePlayers" | "teamPlayers" | "backupPlayers";
      loans?: string[];
      transfers?: string[];
    } = {}
  ) => {
    const clubs = memberships.map((m) => ({
      id: m.clubId,
      name: m.clubId === BORROWER.id ? BORROWER.name : HOME.name,
      ClubPlayerMembership: m,
    }));
    jest.spyOn(Player, "findAll").mockResolvedValue([
      {
        id: "player-1",
        fullName: "Player One",
        getClubs: jest.fn().mockResolvedValue(clubs),
      } as unknown as Player,
    ]);

    const [result] = await new PlayerClubRule().validate({
      club,
      season: 2026,
      loans: options.loans ?? [],
      transfers: options.transfers ?? [],
      teams: [{ team: { id: "team-1" }, [options.role ?? "basePlayers"]: [{ id: "player-1" }] }],
    } as unknown as EnrollmentValidationData);

    return result.errors ?? [];
  };

  const activeClubOf = (errors: EnrollmentValidationError[]) =>
    (errors[0].params as { activeClub?: { id: string; name: string } }).activeClub;

  const messages = async (...args: Parameters<typeof validate>) =>
    (await validate(...args)).map((e) => e.message);

  describe("confirmed memberships only", () => {
    it("accepts a confirmed membership of the club", async () => {
      expect(await messages(HOME, [membership(HOME, SINCE_2020)])).toEqual([]);
    });

    it("does not count a membership Badminton Vlaanderen has not confirmed", async () => {
      expect(await messages(HOME, [membership(HOME, JULY_2026, { confirmed: false })])).toEqual([
        NONE,
      ]);
    });

    it("reports the confirmed club when the player only has an unconfirmed membership here", async () => {
      const errors = await validate(BORROWER, [
        membership(HOME, SINCE_2020),
        membership(BORROWER, JULY_2026, { confirmed: false }),
      ]);
      expect(errors.map((e) => e.message)).toEqual([OTHER]);
      expect(activeClubOf(errors)).toEqual({ id: HOME.id, name: HOME.name });
    });

    it("ignores the transfers and loans a club enters with its enrollment", async () => {
      const elsewhere = [membership(HOME, SINCE_2020)];
      expect(await messages(BORROWER, elsewhere, { transfers: ["player-1"] })).toEqual([OTHER]);
      expect(await messages(BORROWER, elsewhere, { loans: ["player-1"] })).toEqual([OTHER]);
    });
  });

  describe("transfer on Badminton Vlaanderen's list", () => {
    // The old membership ends on 30 June, the new one starts on 1 July.
    const transfer = () => [
      membership(HOME, SINCE_2020, { end: END_OF_JUNE_2026 }),
      membership(BORROWER, JULY_2026),
    ];

    it("counts the player for the new club", async () => {
      expect(await messages(BORROWER, transfer())).toEqual([]);
    });

    it("no longer counts the player for the old club", async () => {
      expect(await messages(HOME, transfer())).toEqual([OTHER]);
    });

    it("counts memberships stored at midnight UTC on the same days", async () => {
      // Older rows, and memberships entered through the frontend.
      const utc = [
        membership(HOME, "2020-07-01T00:00:00.000Z", { end: "2026-06-30T23:59:59.999Z" }),
        membership(BORROWER, "2026-07-01T00:00:00.000Z"),
      ];
      expect(await messages(BORROWER, utc)).toEqual([]);
      expect(await messages(HOME, utc)).toEqual([OTHER]);
    });
  });

  describe("loan on Badminton Vlaanderen's list", () => {
    // The membership of the lending club goes on; the loan runs for the season.
    const loan = () => [
      membership(HOME, SINCE_2020),
      membership(BORROWER, JULY_2026, {
        end: END_OF_JUNE_2027,
        type: ClubMembershipType.LOAN,
      }),
    ];

    it("counts the player for the borrowing club", async () => {
      expect(await messages(BORROWER, loan())).toEqual([]);
    });

    it("does not count the player for the lending club in that season", async () => {
      const errors = await validate(HOME, loan());
      expect(errors.map((e) => e.message)).toEqual([OTHER]);
      expect(activeClubOf(errors)).toEqual({ id: BORROWER.id, name: BORROWER.name });
    });

    it("counts the player for the lending club again once the loan has ended", async () => {
      const lastSeason = [
        membership(HOME, SINCE_2020),
        membership(BORROWER, "2025-07-01T00:00:00.000+02:00", {
          end: END_OF_JUNE_2026,
          type: ClubMembershipType.LOAN,
        }),
      ];
      expect(await messages(HOME, lastSeason)).toEqual([]);
    });

    it("does not count a loan Badminton Vlaanderen has not confirmed", async () => {
      const unconfirmed = [
        membership(HOME, SINCE_2020),
        membership(BORROWER, JULY_2026, {
          end: END_OF_JUNE_2027,
          type: ClubMembershipType.LOAN,
          confirmed: false,
        }),
      ];
      expect(await messages(HOME, unconfirmed)).toEqual([]);
      expect(await messages(BORROWER, unconfirmed)).toEqual([OTHER]);
    });

    it("does not let a loan of last season replace the membership, also when stored at midnight UTC", async () => {
      // Entered through the frontend: 1 July 2025 up to 30 June 2026 23:59:59.999 UTC.
      const lastSeasonUtc = [
        membership(HOME, SINCE_2020),
        membership(BORROWER, "2025-07-01T00:00:00.000Z", {
          end: "2026-06-30T23:59:59.999Z",
          type: ClubMembershipType.LOAN,
        }),
      ];
      expect(await messages(HOME, lastSeasonUtc)).toEqual([]);
    });

    it("applies to team players and backup players as well", async () => {
      expect(await messages(HOME, loan(), { role: "teamPlayers" })).toEqual([OTHER]);
      expect(await messages(HOME, loan(), { role: "backupPlayers" })).toEqual([OTHER]);
    });
  });
});

// The check moment is 1 July in Brussels, whatever the server timezone.
alsoRunInTimezone(__filename, "UTC");
