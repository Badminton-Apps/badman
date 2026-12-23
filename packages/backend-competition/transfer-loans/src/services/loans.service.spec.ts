import { alsoRunInTimezone } from "../../../../../jest.also-run-in-timezone";
import { ClubMembershipType } from "@badman/utils";
import * as XLSX from "xlsx";
import { Club, ClubPlayerMembership, Player } from "@badman/backend-database";
import { Op } from "sequelize";
import { LoansService } from "./loans.service.ts";

jest.mock("xlsx");
jest.mock("@badman/backend-database", () => ({
  Player: { findAll: jest.fn() },
  Club: { findAll: jest.fn() },
  ClubPlayerMembership: Object.assign(jest.fn(), { findAll: jest.fn() }),
}));

const SEASON = 2025;

function mockXlsxRows(rows: object[]) {
  (XLSX.read as jest.Mock).mockReturnValue({ Sheets: { Sheet1: {} }, SheetNames: ["Sheet1"] });
  (XLSX.utils.sheet_to_json as jest.Mock).mockReturnValue(rows);
}

function makeLoanRow(lidnummer = 1001, ontLenendeClubNummer = 42) {
  return {
    Lidnummer: lidnummer,
    Voornaam: "Test",
    Naam: "Player",
    uitlenendeClub: "Lending Club",
    uitlenendeClubNummer: 10,
    ontLenendeClub: "Borrowing Club",
    ontLenendeClubNummer,
  };
}

function makePlayer(id: string, memberId: string) {
  return { id, memberId, fullName: `Player ${id}` } as unknown as Player;
}

function makeClub(id: string, clubId: number) {
  return { id, clubId } as unknown as Club;
}

function makeMembership(
  overrides: Partial<{
    id: string;
    playerId: string;
    clubId: string;
    start: Date;
    end: Date;
    confirmed: boolean;
    membershipType: ClubMembershipType;
  }> = {}
) {
  return {
    id: "m1",
    playerId: "p1",
    clubId: "c1",
    membershipType: ClubMembershipType.LOAN,
    start: new Date(SEASON, 6, 1),
    end: new Date(SEASON + 1, 5, 30),
    confirmed: true,
    save: jest.fn().mockResolvedValue(undefined),
    destroy: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as ClubPlayerMembership;
}

describe("LoansService", () => {
  let service: LoansService;

  beforeEach(() => {
    service = new LoansService();
    (ClubPlayerMembership as unknown as jest.Mock).mockImplementation(() => ({
      save: jest.fn().mockResolvedValue(undefined),
      end: null,
    }));
  });

  afterEach(() => jest.resetAllMocks());

  describe("process", () => {
    it("returns { message: false } when file is empty", async () => {
      mockXlsxRows([]);
      const result = await service.process(Buffer.from(""), SEASON);
      expect(result).toEqual({ message: false });
    });

    it("skips row when player not found in DB", async () => {
      mockXlsxRows([makeLoanRow()]);
      (Player.findAll as jest.Mock).mockResolvedValue([]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([]);

      await service.process(Buffer.from(""), SEASON);

      expect(ClubPlayerMembership as unknown as jest.Mock).not.toHaveBeenCalled();
    });

    it("skips row when borrowing club not found in DB", async () => {
      mockXlsxRows([makeLoanRow(1001, 42)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([]);
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([]);

      await service.process(Buffer.from(""), SEASON);

      expect(ClubPlayerMembership as unknown as jest.Mock).not.toHaveBeenCalled();
    });

    it("creates new loan membership when none exists for player", async () => {
      mockXlsxRows([makeLoanRow(1001, 42)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([]);

      await service.process(Buffer.from(""), SEASON);

      expect(ClubPlayerMembership as unknown as jest.Mock).toHaveBeenCalled();
      const instance = (ClubPlayerMembership as unknown as jest.Mock).mock.results[0].value;
      expect(instance.save).toHaveBeenCalled();
    });

    it("does not create duplicate when loan already exists for same club", async () => {
      mockXlsxRows([makeLoanRow(1001, 42)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([
        makeMembership({ playerId: "p1", clubId: "c1" }),
      ]);

      await service.process(Buffer.from(""), SEASON);

      expect(ClubPlayerMembership as unknown as jest.Mock).not.toHaveBeenCalled();
    });

    // A player can be loaned to one club per season (C950 art. 2; Badminton
    // Vlaanderen in BAD-400). The latest list is what counts: a loan to another
    // club in the same season moves to the club on the list.
    it("moves a loan of the same season to the club on the list instead of adding one", async () => {
      mockXlsxRows([makeLoanRow(1001, 42)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
      const elsewhere = makeMembership({ playerId: "p1", clubId: "other-club", confirmed: false });
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([elsewhere]);

      await service.process(Buffer.from(""), SEASON);

      expect(ClubPlayerMembership as unknown as jest.Mock).not.toHaveBeenCalled();
      expect(elsewhere.clubId).toBe("c1");
      expect(elsewhere.confirmed).toBe(true);
      expect(elsewhere.save).toHaveBeenCalled();
    });

    it("confirms a loan the club entered for the same club", async () => {
      mockXlsxRows([makeLoanRow(1001, 42)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
      const entered = makeMembership({ playerId: "p1", clubId: "c1", confirmed: false });
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([entered]);

      await service.process(Buffer.from(""), SEASON);

      expect(ClubPlayerMembership as unknown as jest.Mock).not.toHaveBeenCalled();
      expect(entered.confirmed).toBe(true);
      expect(entered.save).toHaveBeenCalled();
    });

    it("gives a loan the club entered the dates of the season, Brussels time", async () => {
      mockXlsxRows([makeLoanRow(1001, 42)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
      // The frontend stores the season in UTC.
      const entered = makeMembership({
        playerId: "p1",
        clubId: "c1",
        confirmed: false,
        start: new Date("2025-07-01T00:00:00.000Z"),
        end: new Date("2026-06-30T23:59:59.999Z"),
      });
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([entered]);

      await service.process(Buffer.from(""), SEASON);

      expect(entered.start).toEqual(new Date("2025-06-30T22:00:00.000Z"));
      expect(entered.end).toEqual(new Date("2026-06-30T21:59:59.999Z"));
      expect(entered.save).toHaveBeenCalled();
    });

    it("removes the other loans of the season when one is already for the club on the list", async () => {
      mockXlsxRows([makeLoanRow(1001, 42)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
      const here = makeMembership({ id: "m-here", playerId: "p1", clubId: "c1" });
      const elsewhere = makeMembership({ id: "m-else", playerId: "p1", clubId: "other-club" });
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([elsewhere, here]);

      await service.process(Buffer.from(""), SEASON);

      expect(elsewhere.destroy).toHaveBeenCalled();
      expect(here.destroy).not.toHaveBeenCalled();
      // (playerId, clubId, start) is unique: the others go before the kept loan is saved.
      expect((elsewhere.destroy as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
        (here.save as jest.Mock).mock.invocationCallOrder[0]
      );
    });

    it("keeps one loan when the list names the player twice for different clubs", async () => {
      mockXlsxRows([makeLoanRow(1001, 42), makeLoanRow(1001, 43)]);
      (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
      (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42), makeClub("c2", 43)]);
      (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValue([]);

      await service.process(Buffer.from(""), SEASON);

      expect(ClubPlayerMembership as unknown as jest.Mock).toHaveBeenCalledTimes(1);
      const loan = (ClubPlayerMembership as unknown as jest.Mock).mock.results[0].value;
      expect(loan.clubId).toBe("c2");
    });
  });
});

// Characterization (BAD-409): the dates a loan writes. Tests run with
// TZ=Europe/Brussels, as production does. These pin today's behaviour for the S3 groundwork.
describe("LoansService membership dates (characterization)", () => {
  let service: LoansService;

  beforeEach(() => {
    service = new LoansService();
    (ClubPlayerMembership as unknown as jest.Mock).mockImplementation(() => ({
      save: jest.fn().mockResolvedValue(undefined),
      end: null,
    }));
    jest
      .useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] })
      .setSystemTime(new Date("2025-05-20T14:30:00.000Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.resetAllMocks();
  });

  const processOneLoan = async () => {
    mockXlsxRows([makeLoanRow(1001, 42)]);
    (Player.findAll as jest.Mock).mockResolvedValue([makePlayer("p1", "1001")]);
    (Club.findAll as jest.Mock).mockResolvedValue([makeClub("c1", 42)]);
    (ClubPlayerMembership.findAll as jest.Mock).mockResolvedValueOnce([]);

    await service.process(Buffer.from(""), SEASON);

    const created = (ClubPlayerMembership as unknown as jest.Mock).mock.results[0].value;
    const existingQuery = (ClubPlayerMembership.findAll as jest.Mock).mock.calls[0][0];
    return { created, existingQuery };
  };

  it("creates a loan from 1 July 00:00 to 30 June 23:59:59.999 of the next year, Brussels time", async () => {
    const { created } = await processOneLoan();
    expect((created.start as Date).toISOString()).toBe("2025-06-30T22:00:00.000Z");
    expect((created.end as Date).toISOString()).toBe("2026-06-30T21:59:59.999Z");
  });

  // Changed on purpose in BAD-400: the loans of the season are the ones that
  // start in its window, whatever their end. Loans clubs enter through the
  // frontend end on 30 June 23:59:59.999 UTC, after the window, or have no end.
  it("looks for the loans that start in the same window", async () => {
    const { existingQuery } = await processOneLoan();
    const [start, end] = existingQuery.where.start[Op.between] as Date[];
    expect(start.toISOString()).toBe("2025-06-30T22:00:00.000Z");
    expect(end.toISOString()).toBe("2026-06-30T21:59:59.999Z");
    expect(existingQuery.where.end).toBeUndefined();
  });
});

// The season logic no longer depends on the server timezone (BAD-391).
alsoRunInTimezone(__filename, "UTC");
