import { Assembly, Player, TeamPlayerMembership } from "@badman/backend-database";
import { TeamPlayerAddedVia } from "@badman/utils";
import { Op } from "sequelize";
import { syncTeamPlayersFromLineUp } from "./team-player-list";

describe("syncTeamPlayersFromLineUp (BAD-497)", () => {
  const membership = (playerId: string, addedVia: TeamPlayerAddedVia) =>
    ({ playerId, teamId: "team-1", addedVia }) as TeamPlayerMembership;

  let bulkCreate: jest.SpyInstance;
  let destroy: jest.SpyInstance;
  let otherLineUps: jest.SpyInstance;

  const setUp = ({
    members = [] as TeamPlayerMembership[],
    existingPlayers = null as string[] | null,
    others = [] as Partial<Assembly>[],
  } = {}) => {
    jest.spyOn(TeamPlayerMembership, "findAll").mockResolvedValue(members);
    jest.spyOn(Player, "findAll").mockImplementation(
      async (options) =>
        (existingPlayers ?? (options?.where as { id: string[] }).id ?? []).map((id) => ({
          id,
        })) as Player[]
    );
    bulkCreate = jest.spyOn(TeamPlayerMembership, "bulkCreate").mockResolvedValue([]);
    destroy = jest.spyOn(TeamPlayerMembership, "destroy").mockResolvedValue(0);
    otherLineUps = jest.spyOn(Assembly, "findAll").mockResolvedValue(others as Assembly[]);
  };

  afterEach(() => jest.restoreAllMocks());

  const base = { teamId: "team-1", encounterId: "enc-1", started: false };

  it("adds every player of the line-up who is not on the list yet, as LINEUP", async () => {
    setUp({ members: [membership("p1", TeamPlayerAddedVia.MANUAL)] });

    await syncTeamPlayersFromLineUp({
      ...base,
      before: undefined,
      after: { single1: "p1", double1: ["p2", "p3"], subtitudes: ["p4"] },
    });

    expect(bulkCreate).toHaveBeenCalledTimes(1);
    const rows = bulkCreate.mock.calls[0][0] as Partial<TeamPlayerMembership>[];
    expect(rows.map((r) => r.playerId).sort()).toEqual(["p2", "p3", "p4"]);
    for (const row of rows) {
      expect(row).toMatchObject({ teamId: "team-1", addedVia: TeamPlayerAddedVia.LINEUP });
      expect(row.start).toBeInstanceOf(Date);
    }
    expect(destroy).not.toHaveBeenCalled();
  });

  it("adds a player on two places once", async () => {
    setUp();

    await syncTeamPlayersFromLineUp({
      ...base,
      before: undefined,
      after: { single1: "p1", double1: ["p1", "p2"] },
    });

    const rows = bulkCreate.mock.calls[0][0] as Partial<TeamPlayerMembership>[];
    expect(rows.map((r) => r.playerId).sort()).toEqual(["p1", "p2"]);
  });

  it("skips ids that are not an existing player", async () => {
    setUp({ existingPlayers: ["p1"] });

    await syncTeamPlayersFromLineUp({
      ...base,
      before: undefined,
      after: { single1: "p1", single2: "gone" },
    });

    const rows = bulkCreate.mock.calls[0][0] as Partial<TeamPlayerMembership>[];
    expect(rows.map((r) => r.playerId)).toEqual(["p1"]);
  });

  it("does nothing when everyone is already on the list", async () => {
    setUp({ members: [membership("p1", TeamPlayerAddedVia.LINEUP)] });

    await syncTeamPlayersFromLineUp({
      ...base,
      before: { single1: "p1" },
      after: { single1: "p1" },
    });

    expect(bulkCreate).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
  });

  it("removes a player taken off the line-up before the start who joined through a line-up", async () => {
    setUp({
      members: [
        membership("p1", TeamPlayerAddedVia.LINEUP),
        membership("p2", TeamPlayerAddedVia.LINEUP),
      ],
    });

    await syncTeamPlayersFromLineUp({
      ...base,
      before: { single1: "p1", single2: "p2" },
      after: { single1: "p1" },
    });

    expect(destroy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          teamId: "team-1",
          playerId: { [Op.in]: ["p2"] },
          addedVia: TeamPlayerAddedVia.LINEUP,
        },
      })
    );
    // Only the team's other encounters count as other line-ups.
    expect(otherLineUps).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { teamId: "team-1", encounterId: { [Op.ne]: "enc-1" } },
      })
    );
  });

  it("keeps a player the club added by hand", async () => {
    setUp({ members: [membership("p2", TeamPlayerAddedVia.MANUAL)] });

    await syncTeamPlayersFromLineUp({ ...base, before: { single2: "p2" }, after: {} });

    expect(destroy).not.toHaveBeenCalled();
  });

  it("keeps a player who is on another line-up of the team", async () => {
    setUp({
      members: [
        membership("p2", TeamPlayerAddedVia.LINEUP),
        membership("p3", TeamPlayerAddedVia.LINEUP),
      ],
      others: [{ assembly: { double2: ["p2", "x"] } }],
    });

    await syncTeamPlayersFromLineUp({
      ...base,
      before: { single2: "p2", subtitudes: ["p3"] },
      after: {},
    });

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(destroy.mock.calls[0][0].where.playerId).toEqual({ [Op.in]: ["p3"] });
  });

  it("keeps everyone taken off a line-up from the start on", async () => {
    setUp({ members: [membership("p2", TeamPlayerAddedVia.LINEUP)] });

    await syncTeamPlayersFromLineUp({
      ...base,
      started: true,
      before: { single2: "p2" },
      after: { single2: "p5" },
    });

    expect(destroy).not.toHaveBeenCalled();
    expect(otherLineUps).not.toHaveBeenCalled();
    // A player put on the line-up after the start still joins the list.
    const rows = bulkCreate.mock.calls[0][0] as Partial<TeamPlayerMembership>[];
    expect(rows.map((r) => r.playerId)).toEqual(["p5"]);
  });

  it("passes the transaction to every query", async () => {
    setUp({ members: [membership("p2", TeamPlayerAddedVia.LINEUP)] });
    const transaction = { id: "tx" } as never;

    await syncTeamPlayersFromLineUp({
      ...base,
      before: { single2: "p2" },
      after: { single1: "p1" },
      transaction,
    });

    expect(TeamPlayerMembership.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ transaction })
    );
    expect(bulkCreate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ transaction })
    );
    expect(otherLineUps).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
    expect(destroy).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
  });
});
