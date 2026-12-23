import { ClubPlayerMembership, Location, Team } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { Op } from "sequelize";
import { membershipCheckInstant } from "@badman/utils";
import { ErrorCode } from "../../utils";
import { assertCaptainAndLocationsOfClub, assertLinkOfClub } from "./team-club-fields";

const CLUB = "11111111-1111-4111-8111-111111111111";
const OTHER_CLUB = "22222222-2222-4222-8222-222222222222";
const PLAYER = "33333333-3333-4333-8333-333333333333";
const LOCATION = "44444444-4444-4444-8444-444444444444";

const refusal = async (promise: Promise<unknown>) => {
  const err = (await promise.then(
    () => undefined,
    (e: unknown) => e
  )) as GraphQLError;
  expect(err).toBeInstanceOf(GraphQLError);
  expect(err.extensions["code"]).toBe(ErrorCode.BAD_USER_INPUT);
  return err.extensions;
};

describe("team club fields (BAD-482)", () => {
  afterEach(() => jest.restoreAllMocks());

  describe("assertLinkOfClub", () => {
    // Called when the club has no team with the link in this season yet.
    const args = (overrides = {}) => ({
      link: "link-1",
      clubId: CLUB,
      season: 2027,
      allowOtherClubLink: false,
      ...overrides,
    });
    const teams = (...rows: { clubId: string; season: number }[]) =>
      jest.spyOn(Team, "findAll").mockResolvedValue(rows as Team[]);

    it("reads the teams with the link up to this season, newest first", async () => {
      const findAll = teams();

      await assertLinkOfClub(args());

      const options = findAll.mock.calls[0][0];
      expect(options?.where).toEqual({ link: "link-1", season: { [Op.lte]: 2027 } });
      expect(options?.order).toEqual([["season", "DESC"]]);
    });

    it("accepts a new link", async () => {
      teams();
      await expect(assertLinkOfClub(args())).resolves.toBeUndefined();
    });

    it("accepts a link whose most recent earlier team is the club's", async () => {
      teams({ clubId: CLUB, season: 2026 }, { clubId: CLUB, season: 2025 });
      await expect(assertLinkOfClub(args())).resolves.toBeUndefined();
    });

    it("accepts a team Badminton Vlaanderen moved to the club, in the season after the move", async () => {
      // The team was another club's until 2025 and was moved to this club in 2026.
      teams({ clubId: CLUB, season: 2026 }, { clubId: OTHER_CLUB, season: 2025 });
      await expect(assertLinkOfClub(args())).resolves.toBeUndefined();
    });

    it("refuses a link whose most recent earlier team is another club's", async () => {
      teams({ clubId: OTHER_CLUB, season: 2026 }, { clubId: CLUB, season: 2025 });
      await expect(refusal(assertLinkOfClub(args()))).resolves.toMatchObject({ field: "link" });
    });

    it("lets a global club admin continue another club's link from an earlier season", async () => {
      teams({ clubId: OTHER_CLUB, season: 2026 });
      await expect(assertLinkOfClub(args({ allowOtherClubLink: true }))).resolves.toBeUndefined();
    });

    it("refuses a link another club uses in the same season, also for a global club admin", async () => {
      teams({ clubId: OTHER_CLUB, season: 2027 }, { clubId: CLUB, season: 2026 });

      await expect(
        refusal(assertLinkOfClub(args({ allowOtherClubLink: true })))
      ).resolves.toMatchObject({ field: "link" });
    });

    it("adds the extra error details", async () => {
      teams({ clubId: OTHER_CLUB, season: 2026 });

      await expect(
        refusal(assertLinkOfClub(args({ errorExtensions: { inputIndex: 3 } })))
      ).resolves.toMatchObject({ field: "link", inputIndex: 3 });
    });

    it("does nothing without a link", async () => {
      const findAll = jest.spyOn(Team, "findAll");
      await assertLinkOfClub(args({ link: undefined }));
      await assertLinkOfClub(args({ link: null }));
      expect(findAll).not.toHaveBeenCalled();
    });
  });

  describe("assertCaptainAndLocationsOfClub", () => {
    it("accepts a captain with a confirmed membership of the club", async () => {
      const findMembership = jest
        .spyOn(ClubPlayerMembership, "findOne")
        .mockResolvedValue({ id: "m" } as ClubPlayerMembership);

      await assertCaptainAndLocationsOfClub({
        clubId: CLUB,
        season: 2027,
        captain: { field: "captainId", id: PLAYER },
      });

      const where = findMembership.mock.calls[0][0]?.where as Record<string, unknown>;
      expect(where).toEqual(
        expect.objectContaining({ playerId: PLAYER, clubId: CLUB, confirmed: true })
      );
    });

    it("checks the captain's membership against the team's season", async () => {
      // A membership that ends on 30 June 2027 does not count for a team of 2027.
      jest.useFakeTimers({ now: new Date("2027-05-15T10:00:00Z") });
      const findMembership = jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);

      await expect(
        refusal(
          assertCaptainAndLocationsOfClub({
            clubId: CLUB,
            season: 2027,
            captain: { field: "captainId", id: PLAYER },
          })
        )
      ).resolves.toMatchObject({ field: "captainId" });
      const where = findMembership.mock.calls[0][0]?.where as Record<string | symbol, unknown>;
      expect(where[Op.or]).toEqual([
        { end: null },
        { end: { [Op.gt]: membershipCheckInstant(2027) } },
      ]);
      jest.useRealTimers();
    });

    it("refuses a captain without a confirmed, not-ended membership of the club", async () => {
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);

      await expect(
        refusal(
          assertCaptainAndLocationsOfClub({
            clubId: CLUB,
            season: 2027,
            captain: { field: "captainId", id: PLAYER },
          })
        )
      ).resolves.toMatchObject({ field: "captainId" });
    });

    it("refuses a captain id that is not an id", async () => {
      const findMembership = jest.spyOn(ClubPlayerMembership, "findOne");

      await expect(
        refusal(
          assertCaptainAndLocationsOfClub({
            clubId: CLUB,
            season: 2027,
            captain: { field: "captainId", id: "not-an-id" },
          })
        )
      ).resolves.toMatchObject({ field: "captainId" });
      expect(findMembership).not.toHaveBeenCalled();
    });

    it("accepts a location of the club", async () => {
      jest
        .spyOn(Location, "findByPk")
        .mockResolvedValue({ id: LOCATION, clubId: CLUB } as Location);

      await expect(
        assertCaptainAndLocationsOfClub({
          clubId: CLUB,
          season: 2027,
          locations: [{ field: "prefferedLocationId", id: LOCATION }],
        })
      ).resolves.toBeUndefined();
    });

    it("refuses a location of another club, naming the field", async () => {
      jest
        .spyOn(Location, "findByPk")
        .mockResolvedValue({ id: LOCATION, clubId: OTHER_CLUB } as Location);

      await expect(
        refusal(
          assertCaptainAndLocationsOfClub({
            clubId: CLUB,
            season: 2027,
            locations: [{ field: "prefferedLocation2Id", id: LOCATION }],
            errorExtensions: { inputIndex: 1 },
          })
        )
      ).resolves.toMatchObject({ field: "prefferedLocation2Id", inputIndex: 1 });
    });

    it("refuses a location that does not exist", async () => {
      jest.spyOn(Location, "findByPk").mockResolvedValue(null);

      await expect(
        refusal(
          assertCaptainAndLocationsOfClub({
            clubId: CLUB,
            season: 2027,
            locations: [{ field: "prefferedLocationId", id: LOCATION }],
          })
        )
      ).resolves.toMatchObject({ field: "prefferedLocationId" });
    });

    it("skips empty values", async () => {
      const findMembership = jest.spyOn(ClubPlayerMembership, "findOne");
      const findLocation = jest.spyOn(Location, "findByPk");

      await assertCaptainAndLocationsOfClub({
        clubId: CLUB,
        season: 2027,
        captain: { field: "captainId", id: null },
        locations: [{ field: "prefferedLocationId", id: undefined }],
      });

      expect(findMembership).not.toHaveBeenCalled();
      expect(findLocation).not.toHaveBeenCalled();
    });
  });
});
