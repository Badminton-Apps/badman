import { Club, ClubPlayerMembership, Player } from "@badman/backend-database";
import { UpdateRankingService, MembersRolePerGroupData } from "./update-ranking.service";

/**
 * When the ranking upload with club updates confirms the club a player is
 * already at, it ends the player's other open club memberships on the day
 * before that club's start (BAD-435). A player new to the club keeps the
 * other memberships open: BAD-434.
 */
describe("UpdateRankingService club updates (BAD-435)", () => {
  const service = new UpdateRankingService({} as never);
  const updateClubs = (data: MembersRolePerGroupData[], players: Player[]) =>
    (
      service as unknown as {
        updateClubs: (data: MembersRolePerGroupData[], players: Player[]) => Promise<void>;
      }
    ).updateClubs(data, players);

  const membership = (start: string) =>
    ({
      id: `membership-${start}`,
      start: new Date(start),
      end: null as Date | null,
      confirmed: false,
      save: jest.fn(),
      destroy: jest.fn(),
    }) as unknown as ClubPlayerMembership;
  const clubWith = (id: string, m: ClubPlayerMembership) =>
    ({ id, ClubPlayerMembership: m }) as unknown as Club;

  afterEach(() => jest.restoreAllMocks());

  it("ends every other open membership on the day before the start", async () => {
    jest.spyOn(Club, "findAll").mockResolvedValue([{ id: "club-new", name: "New club" }] as never);
    jest.spyOn(ClubPlayerMembership, "bulkCreate").mockResolvedValue([]);

    const current = membership("2026-09-01");
    const otherA = membership("2024-09-01");
    const otherB = membership("2025-09-01");
    const player = {
      id: "player-1",
      memberId: "123",
      getClubs: jest
        .fn()
        .mockResolvedValue([
          clubWith("club-new", current),
          clubWith("club-a", otherA),
          clubWith("club-b", otherB),
        ]),
    } as unknown as Player;

    await updateClubs(
      [
        {
          memberId: "123",
          clubName: "New club",
          startdate: new Date("2026-09-01T00:00:00"),
        } as MembersRolePerGroupData,
      ],
      [player]
    );

    const dayBefore = new Date("2026-08-31T00:00:00");
    expect(otherA.end).toEqual(dayBefore);
    expect(otherB.end).toEqual(dayBefore);
  });
});
