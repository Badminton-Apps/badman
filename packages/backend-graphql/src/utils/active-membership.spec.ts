import { ClubPlayerMembership } from "@badman/backend-database";
import { membershipCheckInstant } from "@badman/utils";
import { Op } from "sequelize";
import { hasClubMembership } from "./active-membership";

const PLAYER = "33333333-3333-4333-8333-333333333333";
const CLUB = "11111111-1111-4111-8111-111111111111";

describe("hasClubMembership (BAD-482)", () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const whereOf = async (season: number) => {
    const findOne = jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValue(null);
    await hasClubMembership(PLAYER, CLUB, { season });
    return findOne.mock.calls[0][0]?.where as Record<string | symbol, unknown>;
  };

  it("needs a confirmed membership of the club, with no bound on its start", async () => {
    const where = await whereOf(2026);

    expect(where).toEqual(
      expect.objectContaining({ playerId: PLAYER, clubId: CLUB, confirmed: true })
    );
    // A membership that starts later (a transfer on 1 July) counts.
    expect(where).not.toHaveProperty("start");
  });

  it("for next season's team, needs the membership to run past the start of that season", async () => {
    // During the enrollment in May 2027, for a team of season 2027.
    jest.useFakeTimers({ now: new Date("2027-05-15T10:00:00Z") });

    const where = await whereOf(2027);

    // A membership ending on 30 June 2027 does not count; one ending later does.
    expect(where[Op.or]).toEqual([
      { end: null },
      { end: { [Op.gt]: membershipCheckInstant(2027) } },
    ]);
  });

  it("for a team of a season that has started, needs the membership to run past today", async () => {
    const now = new Date("2027-02-01T10:00:00Z");
    jest.useFakeTimers({ now });

    const where = await whereOf(2026);

    expect(where[Op.or]).toEqual([{ end: null }, { end: { [Op.gt]: now } }]);
  });

  it("answers whether such a membership exists", async () => {
    jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValueOnce({ id: "m" } as never);
    await expect(hasClubMembership(PLAYER, CLUB, { season: 2026 })).resolves.toBe(true);

    jest.spyOn(ClubPlayerMembership, "findOne").mockResolvedValueOnce(null);
    await expect(hasClubMembership(PLAYER, CLUB, { season: 2026 })).resolves.toBe(false);
  });
});
