import {
  Assembly,
  AuditService,
  Player,
  Team,
  TeamPlayerMembership,
} from "@badman/backend-database";
import { LoggingAction, TeamPlayerAddedVia } from "@badman/utils";
import { Sequelize } from "sequelize-typescript";
import { Op } from "sequelize";
import { syncTeamPlayersFromLineUp } from "./team-player-list";

describe("syncTeamPlayersFromLineUp (BAD-497)", () => {
  const membership = (playerId: string, addedVia: TeamPlayerAddedVia, end?: Date) =>
    ({ playerId, teamId: "team-1", addedVia, end }) as TeamPlayerMembership;

  let bulkCreate: jest.SpyInstance;
  let destroy: jest.SpyInstance;
  let update: jest.SpyInstance;
  let otherLineUps: jest.SpyInstance;
  let lockTeam: jest.SpyInstance;
  let audit: jest.SpyInstance;
  let transaction: { LOCK: { UPDATE: string }; commit: jest.Mock; rollback: jest.Mock };
  let sequelize: Sequelize;

  const setUp = ({
    members = [] as TeamPlayerMembership[],
    existingPlayers = null as string[] | null,
    others = [] as Partial<Assembly>[],
  } = {}) => {
    transaction = { LOCK: { UPDATE: "UPDATE" }, commit: jest.fn(), rollback: jest.fn() };
    sequelize = { transaction: jest.fn().mockResolvedValue(transaction) } as unknown as Sequelize;
    lockTeam = jest.spyOn(Team, "findByPk").mockResolvedValue({ id: "team-1" } as Team);
    jest.spyOn(TeamPlayerMembership, "findAll").mockResolvedValue(members);
    jest.spyOn(Player, "findAll").mockImplementation(
      async (options) =>
        (existingPlayers ?? (options?.where as { id: string[] }).id ?? []).map((id) => ({
          id,
        })) as Player[]
    );
    bulkCreate = jest.spyOn(TeamPlayerMembership, "bulkCreate").mockResolvedValue([]);
    destroy = jest.spyOn(TeamPlayerMembership, "destroy").mockResolvedValue(0);
    update = jest.spyOn(TeamPlayerMembership, "update").mockResolvedValue([0] as never);
    audit = jest.spyOn(AuditService, "recordMany").mockResolvedValue();
    otherLineUps = jest.spyOn(Assembly, "findAll").mockResolvedValue(others as Assembly[]);
  };

  afterEach(() => jest.restoreAllMocks());

  const base = { teamId: "team-1", encounterId: "enc-1", started: false, actorId: "saver" };
  const sync = (args: Omit<Parameters<typeof syncTeamPlayersFromLineUp>[1], "actorId">) =>
    syncTeamPlayersFromLineUp(sequelize, { actorId: "saver", ...args });

  it("adds every player of the line-up who is not on the list yet, as LINEUP", async () => {
    setUp({ members: [membership("p1", TeamPlayerAddedVia.MANUAL)] });

    await sync({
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

    await sync({
      ...base,
      before: undefined,
      after: { single1: "p1", double1: ["p1", "p2"] },
    });

    const rows = bulkCreate.mock.calls[0][0] as Partial<TeamPlayerMembership>[];
    expect(rows.map((r) => r.playerId).sort()).toEqual(["p1", "p2"]);
  });

  it("skips ids that are not an existing player", async () => {
    setUp({ existingPlayers: ["p1"] });

    await sync({
      ...base,
      before: undefined,
      after: { single1: "p1", single2: "gone" },
    });

    const rows = bulkCreate.mock.calls[0][0] as Partial<TeamPlayerMembership>[];
    expect(rows.map((r) => r.playerId)).toEqual(["p1"]);
  });

  it("does nothing when everyone is already on the list", async () => {
    setUp({ members: [membership("p1", TeamPlayerAddedVia.LINEUP)] });

    await sync({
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

    await sync({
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

    await sync({ ...base, before: { single2: "p2" }, after: {} });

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

    await sync({
      ...base,
      before: { single2: "p2", subtitudes: ["p3"] },
      after: {},
    });

    expect(destroy).toHaveBeenCalledTimes(1);
    expect(destroy.mock.calls[0][0].where.playerId).toEqual({ [Op.in]: ["p3"] });
  });

  it("keeps everyone taken off a line-up from the start on", async () => {
    setUp({ members: [membership("p2", TeamPlayerAddedVia.LINEUP)] });

    await sync({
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

  it("runs in one transaction that locks the team row first (F1)", async () => {
    setUp({ members: [membership("p2", TeamPlayerAddedVia.LINEUP)] });

    await sync({ ...base, before: { single2: "p2" }, after: { single1: "p1" } });

    expect(lockTeam).toHaveBeenCalledWith("team-1", {
      attributes: ["id"],
      lock: "UPDATE",
      transaction,
    });
    expect(lockTeam.mock.invocationCallOrder[0]).toBeLessThan(
      (TeamPlayerMembership.findAll as jest.Mock).mock.invocationCallOrder[0]
    );
    for (const spy of [TeamPlayerMembership.findAll as jest.Mock, otherLineUps]) {
      expect(spy).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
    }
    expect(bulkCreate).toHaveBeenCalledWith(expect.anything(), { transaction });
    expect(destroy).toHaveBeenCalledWith(expect.objectContaining({ transaction }));
    expect(transaction.commit).toHaveBeenCalled();
  });

  it("rolls back and rethrows when a write fails", async () => {
    setUp();
    bulkCreate.mockRejectedValue(new Error("insert failed"));

    await expect(sync({ ...base, before: undefined, after: { single1: "p1" } })).rejects.toThrow(
      "insert failed"
    );
    expect(transaction.rollback).toHaveBeenCalled();
    expect(transaction.commit).not.toHaveBeenCalled();
  });

  it("does nothing for a team that is gone", async () => {
    setUp();
    lockTeam.mockResolvedValue(null);

    await sync({ ...base, before: undefined, after: { single1: "p1" } });

    expect(bulkCreate).not.toHaveBeenCalled();
    expect(transaction.commit).toHaveBeenCalled();
  });

  it("keeps a player who is on the line-up kept from the start of another encounter (F2)", async () => {
    setUp({
      members: [membership("p2", TeamPlayerAddedVia.LINEUP)],
      others: [{ assembly: { single1: "x" }, startAssembly: { single1: "p2" } }],
    });

    await sync({ ...base, before: { single2: "p2" }, after: {} });

    expect(otherLineUps).toHaveBeenCalledWith(
      expect.objectContaining({ attributes: ["assembly", "startAssembly"] })
    );
    expect(destroy).not.toHaveBeenCalled();
  });

  it("opens an ended row again for a player put on the line-up (F3)", async () => {
    setUp({
      members: [
        membership("p1", TeamPlayerAddedVia.MANUAL, new Date("2026-06-01")),
        membership("p2", TeamPlayerAddedVia.MANUAL, new Date("2026-06-01")),
      ],
    });

    await sync({ ...base, before: undefined, after: { single1: "p1" } });

    expect(update).toHaveBeenCalledWith(
      { end: null },
      { where: { teamId: "team-1", playerId: { [Op.in]: ["p1"] } }, transaction }
    );
    expect(bulkCreate).not.toHaveBeenCalled();
  });

  it("writes an audit entry per player taken off the list, like a removal by the club (F7)", async () => {
    setUp({
      members: [
        membership("p2", TeamPlayerAddedVia.LINEUP),
        membership("p3", TeamPlayerAddedVia.LINEUP),
      ],
    });

    await sync({ ...base, before: { single2: "p2", single3: "p3" }, after: {} });

    expect(audit).toHaveBeenCalledWith(
      ["p2", "p3"].map((playerId) => ({
        action: LoggingAction.RecordDeleted,
        actorId: "saver",
        entity: "Team",
        id: "team-1",
        before: { playerId },
      })),
      transaction
    );
  });

  it("writes no audit entry when nobody leaves", async () => {
    setUp({ members: [membership("p2", TeamPlayerAddedVia.MANUAL)] });

    await sync({ ...base, before: { single2: "p2" }, after: {} });

    expect(audit).not.toHaveBeenCalled();
  });
});
