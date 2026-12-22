import { ClubPlayerMembership, Location, Team } from "@badman/backend-database";
import { GraphQLError } from "graphql";
import { Op } from "sequelize";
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
    const args = (overrides = {}) => ({
      link: "link-1",
      clubId: CLUB,
      season: 2027,
      allowOtherClubLink: false,
      ...overrides,
    });

    it("looks only at teams of other clubs with that link", async () => {
      const findAll = jest.spyOn(Team, "findAll").mockResolvedValue([]);

      await assertLinkOfClub(args());

      const where = findAll.mock.calls[0][0]?.where as Record<string | symbol, unknown>;
      expect(where).toEqual({ link: "link-1", clubId: { [Op.ne]: CLUB } });
    });

    it("accepts a link only the club's own teams use", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([]);
      await expect(assertLinkOfClub(args())).resolves.toBeUndefined();
    });

    it("refuses a link an earlier team of another club uses", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([{ clubId: OTHER_CLUB, season: 2026 } as Team]);

      await expect(refusal(assertLinkOfClub(args()))).resolves.toMatchObject({ field: "link" });
    });

    it("lets a global club admin continue another club's link from an earlier season", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([{ clubId: OTHER_CLUB, season: 2026 } as Team]);

      await expect(assertLinkOfClub(args({ allowOtherClubLink: true }))).resolves.toBeUndefined();
    });

    it("refuses a link another club uses in the same season, also for a global club admin", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([{ clubId: OTHER_CLUB, season: 2027 } as Team]);

      await expect(
        refusal(assertLinkOfClub(args({ allowOtherClubLink: true })))
      ).resolves.toMatchObject({ field: "link" });
    });

    it("adds the extra error details", async () => {
      jest.spyOn(Team, "findAll").mockResolvedValue([{ clubId: OTHER_CLUB, season: 2026 } as Team]);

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
        captain: { field: "captainId", id: PLAYER },
      });

      const where = findMembership.mock.calls[0][0]?.where as Record<string, unknown>;
      expect(where).toEqual(
        expect.objectContaining({ playerId: PLAYER, clubId: CLUB, confirmed: true })
      );
    });

    it("refuses a captain without a confirmed, not-ended membership of the club", async () => {
      jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);

      await expect(
        refusal(
          assertCaptainAndLocationsOfClub({
            clubId: CLUB,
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
        captain: { field: "captainId", id: null },
        locations: [{ field: "prefferedLocationId", id: undefined }],
      });

      expect(findMembership).not.toHaveBeenCalled();
      expect(findLocation).not.toHaveBeenCalled();
    });
  });
});
