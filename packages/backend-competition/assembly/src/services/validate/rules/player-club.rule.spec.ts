import { alsoRunInTimezone } from "../../../../../../../jest.also-run-in-timezone";
import { Club, ClubPlayerMembership, DatabaseModule, Player } from "@badman/backend-database";
import { ClubMembershipType } from "@badman/utils";
import { ConfigModule } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { AssemblyValidationData } from "../../../models";
import { PlayerClubRule } from "./player-club.rule";

/**
 * Only players who are members of the club, or officially transferred or
 * loaned to it, may be on the line-up (C320 art. 44§1, 52§4; BAD-460). A
 * loaned player plays for the borrowing club only (C950 art. 2; Badminton
 * Vlaanderen, S1-V7). Membership counts on the day of the encounter (S1-V12).
 *
 * A warning, not an error, until memberships come from Twizzit: many are
 * entered in Badman after the player's first encounter (BAD-460).
 */
const HOME = { id: "home-club", name: "Home" } as Club;
const OTHER = { id: "other-club", name: "Other" } as Club;

const NONE = "all.competition.team-assembly.warnings.player-club-none";
const NOT_A_MEMBER = "all.competition.team-assembly.warnings.player-club";

// Saturday 14 November 2026, 17:00 in Brussels.
const ENCOUNTER = new Date("2026-11-14T17:00:00.000+01:00");
const JULY_2026 = "2026-07-01T00:00:00.000+02:00";
const END_OF_JUNE_2026 = "2026-06-30T23:59:59.999+02:00";

const membership = (
  club: Club,
  start: string,
  options: { end?: string; confirmed?: boolean; type?: ClubMembershipType } = {}
) => {
  const m = new ClubPlayerMembership({
    clubId: club.id,
    playerId: "p1",
    start: new Date(start),
    end: options.end ? new Date(options.end) : undefined,
    confirmed: options.confirmed ?? true,
    membershipType: options.type ?? ClubMembershipType.NORMAL,
  } as ClubPlayerMembership);
  m.club = club;
  return m;
};

describe("PlayerClubRule (line-up, C320 art. 44§1, BAD-460)", () => {
  let module: TestingModule;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [DatabaseModule, ConfigModule.forRoot({ envFilePath: ".env.test" })],
    }).compile();
  });

  afterAll(async () => module?.close());

  const player = { id: "p1", fullName: "Player One" } as Player;

  const validate = (
    memberships: ClubPlayerMembership[] | undefined,
    data: Partial<AssemblyValidationData> = {}
  ) =>
    new PlayerClubRule().validate({
      club: HOME,
      encounter: { date: ENCOUNTER },
      single1: player,
      memberships: memberships && new Map([["p1", memberships]]),
      ...data,
    } as AssemblyValidationData);

  it("accepts a member of the club", async () => {
    const result = await validate([membership(HOME, "2020-07-01T00:00:00.000+02:00")]);
    expect(result).toEqual({ valid: true, warnings: [] });
  });

  it("warns for a player of another club, without blocking", async () => {
    const result = await validate([membership(OTHER, "2020-07-01T00:00:00.000+02:00")]);
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([
      {
        message: NOT_A_MEMBER,
        params: {
          player: { id: "p1", fullName: "Player One" },
          club: { id: "home-club", name: "Home" },
          activeClub: { id: "other-club", name: "Other" },
        },
      },
    ]);
  });

  it("accepts a player transferred to the club on 1 July", async () => {
    const result = await validate([
      membership(OTHER, "2020-07-01T00:00:00.000+02:00", { end: END_OF_JUNE_2026 }),
      membership(HOME, JULY_2026),
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("warns for a player transferred away from the club", async () => {
    const result = await validate([
      membership(HOME, "2020-07-01T00:00:00.000+02:00", { end: END_OF_JUNE_2026 }),
      membership(OTHER, JULY_2026),
    ]);
    expect(result.warnings?.[0]).toMatchObject({ message: NOT_A_MEMBER });
  });

  it("accepts a player loaned to the club", async () => {
    const result = await validate([
      membership(OTHER, "2020-07-01T00:00:00.000+02:00"),
      membership(HOME, JULY_2026, { type: ClubMembershipType.LOAN }),
    ]);
    expect(result.warnings).toEqual([]);
  });

  it("warns for a member loaned to another club, who plays for that club only", async () => {
    const result = await validate([
      membership(HOME, "2020-07-01T00:00:00.000+02:00"),
      membership(OTHER, JULY_2026, { type: ClubMembershipType.LOAN }),
    ]);
    expect(result.warnings?.[0]).toMatchObject({
      message: NOT_A_MEMBER,
      params: { activeClub: { id: "other-club" } },
    });
  });

  it("does not count a membership Badminton Vlaanderen did not confirm", async () => {
    const result = await validate([membership(HOME, JULY_2026, { confirmed: false })]);
    expect(result.warnings).toEqual([
      { message: NONE, params: { player: { id: "p1", fullName: "Player One" } } },
    ]);
  });

  it("counts membership on the day of the encounter, not today", async () => {
    // The membership starts the Monday after the encounter.
    const result = await validate([membership(HOME, "2026-11-16T00:00:00.000+01:00")]);
    expect(result.warnings?.[0]).toMatchObject({ message: NONE });
  });

  it("checks substitutes too", async () => {
    const result = await validate([membership(OTHER, "2020-07-01T00:00:00.000+02:00")], {
      single1: undefined,
      subtitudes: [player],
    });
    expect(result.warnings).toHaveLength(1);
  });

  it("warns once for a player on several places of the line-up", async () => {
    const result = await validate([membership(OTHER, "2020-07-01T00:00:00.000+02:00")], {
      double1: [player, player],
      subtitudes: [player],
    });
    expect(result.warnings).toHaveLength(1);
  });

  it("names the club by its id when the club was not loaded with the membership", async () => {
    const m = membership(OTHER, "2020-07-01T00:00:00.000+02:00");
    m.club = undefined;
    const result = await validate([m]);
    expect(result.warnings?.[0]?.params).toMatchObject({ activeClub: { id: "other-club" } });
  });

  it("checks nothing without a club, an encounter date or loaded memberships", async () => {
    const otherClub = [membership(OTHER, "2020-07-01T00:00:00.000+02:00")];
    expect((await validate(otherClub, { club: undefined })).warnings).toEqual([]);
    expect((await validate(otherClub, { encounter: undefined })).warnings).toEqual([]);
    expect((await validate(undefined)).warnings).toEqual([]);
  });
});

alsoRunInTimezone(__filename, "UTC");
