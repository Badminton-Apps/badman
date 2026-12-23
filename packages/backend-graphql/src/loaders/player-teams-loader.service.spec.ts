import { Team, TeamPlayerMembership } from "@badman/backend-database";
import { Op } from "sequelize";
import { PlayerTeamsLoaderService } from "./player-teams-loader.service";

/**
 * A player list's `teams` field (BAD-415, S2 research B2): a club's players tab
 * asked for each of 1,121 players' teams separately.
 */
describe("PlayerTeamsLoaderService", () => {
  let service: PlayerTeamsLoaderService;

  beforeEach(() => {
    service = new PlayerTeamsLoaderService();
  });

  afterEach(() => jest.restoreAllMocks());

  const team = (id: string) =>
    Object.assign(Object.create({ kind: "team" }), {
      id,
      name: `team ${id}`,
      dataValues: { id, name: `team ${id}` },
      _previousDataValues: { id, name: `team ${id}` },
    }) as Team;

  it("loads the teams of many players in two queries, each with that player's membership", async () => {
    const memberships = [
      { playerId: "p1", teamId: "t1", membershipType: "REGULAR" },
      { playerId: "p2", teamId: "t1", membershipType: "BACKUP" },
      { playerId: "p2", teamId: "t2", membershipType: "REGULAR" },
      { playerId: "p2", teamId: "old", membershipType: "REGULAR" },
    ];
    jest.spyOn(TeamPlayerMembership, "findAll").mockResolvedValue(memberships as never);
    const findTeams = jest
      .spyOn(Team, "findAll")
      .mockResolvedValue([team("t1"), team("t2")] as never);

    const [p1, p2, p3] = await Promise.all([
      service.teams("p1", { season: 2025 }),
      service.teams("p2", { season: 2025 }),
      service.teams("p3", { season: 2025 }),
    ]);

    expect(TeamPlayerMembership.findAll).toHaveBeenCalledTimes(1);
    expect(TeamPlayerMembership.findAll).toHaveBeenCalledWith({
      where: { playerId: { [Op.in]: ["p1", "p2", "p3"] } },
    });
    expect(findTeams).toHaveBeenCalledTimes(2);
    expect(findTeams).toHaveBeenCalledWith({
      where: { [Op.and]: [{ season: 2025 }, { id: { [Op.in]: ["t1", "t2", "old"] } }] },
    });
    expect(p1.map((t) => [t.id, t.TeamPlayerMembership.membershipType])).toEqual([
      ["t1", "REGULAR"],
    ]);
    // The team outside the filter ("old") is left out.
    expect(p2.map((t) => [t.id, t.TeamPlayerMembership.membershipType])).toEqual([
      ["t1", "BACKUP"],
      ["t2", "REGULAR"],
    ]);
    expect(p3).toEqual([]);
    // Each player gets their own copy of a shared team, on the model's prototype.
    expect(p1[0]).not.toBe(p2[0]);
    expect((p1[0] as unknown as { kind: string }).kind).toBe("team");
    expect(p1[0].name).toBe("team t1");
    // Each copy has its own data, with its own membership in it.
    const data = (t: Team) => (t as unknown as { dataValues: Record<string, unknown> }).dataValues;
    expect(data(p1[0]).TeamPlayerMembership).toBe(memberships[0]);
    expect(data(p2[0]).TeamPlayerMembership).toBe(memberships[1]);
    expect(data(p1[0])).not.toBe(data(p2[0]));
  });

  it("keeps a client id filter next to the batch's own id list", async () => {
    jest
      .spyOn(TeamPlayerMembership, "findAll")
      .mockResolvedValue([{ playerId: "p1", teamId: "t1" }] as never);
    const findTeams = jest.spyOn(Team, "findAll").mockResolvedValue([] as never);

    await service.teams("p1", { id: "t9", season: 2025 });

    expect(findTeams).toHaveBeenCalledWith({
      where: { [Op.and]: [{ id: "t9", season: 2025 }, { id: { [Op.in]: ["t1"] } }] },
    });
  });

  it("adds the teams a player captains without being on their list (S1-V6, BAD-497)", async () => {
    jest
      .spyOn(TeamPlayerMembership, "findAll")
      .mockResolvedValue([{ playerId: "p1", teamId: "t1" }] as never);
    const captained = Object.assign(team("t2"), { captainId: "p1" });
    const onListToo = Object.assign(team("t1"), { captainId: "p1" });
    const findTeams = jest
      .spyOn(Team, "findAll")
      .mockResolvedValueOnce([team("t1")] as never)
      .mockResolvedValueOnce([onListToo, captained] as never);

    const [p1, p2] = await Promise.all([
      service.teams("p1", { season: 2025 }),
      service.teams("p2", { season: 2025 }),
    ]);

    expect(findTeams).toHaveBeenCalledTimes(2);
    expect(findTeams).toHaveBeenLastCalledWith({
      where: { [Op.and]: [{ season: 2025 }, { captainId: { [Op.in]: ["p1", "p2"] } }] },
    });
    // t1 once, with its membership; t2 without one.
    expect(p1.map((t) => t.id)).toEqual(["t1", "t2"]);
    expect(p1[0].TeamPlayerMembership).toEqual({ playerId: "p1", teamId: "t1" });
    expect(p1[1].TeamPlayerMembership).toBeUndefined();
    expect(p2).toEqual([]);
  });

  it("runs one batch per distinct filter", async () => {
    jest.spyOn(TeamPlayerMembership, "findAll").mockResolvedValue([] as never);
    const findTeams = jest.spyOn(Team, "findAll").mockResolvedValue([] as never);

    await Promise.all([
      service.teams("p1", { season: 2025 }),
      service.teams("p1", { season: 2024 }),
    ]);

    expect(TeamPlayerMembership.findAll).toHaveBeenCalledTimes(2);
    // Only the captain lookups: nobody had a membership.
    expect(findTeams).toHaveBeenCalledTimes(2);
  });

  it("only batches plain filters: operators make the caller keep its own query", () => {
    expect(PlayerTeamsLoaderService.canBatch({ season: 2025, type: "M" })).toBe(true);
    expect(PlayerTeamsLoaderService.canBatch({ season: { [Op.gte]: 2024 } })).toBe(false);
    expect(PlayerTeamsLoaderService.canBatch({ [Op.or]: [{ season: 2025 }] })).toBe(false);
    expect(PlayerTeamsLoaderService.canBatch({ season: [2024, 2025] })).toBe(false);
    expect(
      PlayerTeamsLoaderService.canBatch({ "$TeamPlayerMembership.membershipType$": "BACKUP" })
    ).toBe(false);
    expect(PlayerTeamsLoaderService.canBatch({ "Team.season": 2025 })).toBe(false);
    expect(PlayerTeamsLoaderService.canBatch({ season: Number.NaN })).toBe(false);
  });
});
