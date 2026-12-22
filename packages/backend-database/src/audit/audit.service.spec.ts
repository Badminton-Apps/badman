import { RequestContext } from "@badman/backend-logging";
import { LoggingAction } from "@badman/utils";
import { Transaction } from "sequelize";
import { Logging } from "../models/system/logging.model";
import { AuditService } from "./audit.service";

describe("AuditService (BAD-473)", () => {
  const transaction = {} as Transaction;
  let create: jest.SpyInstance;
  let bulkCreate: jest.SpyInstance;

  beforeEach(() => {
    create = jest.spyOn(Logging, "create").mockResolvedValue({} as Logging);
    bulkCreate = jest.spyOn(Logging, "bulkCreate").mockResolvedValue([]);
  });

  afterEach(() => jest.restoreAllMocks());

  it("writes the entry in the change's transaction, keeping the actor in meta", async () => {
    await AuditService.record(
      {
        action: LoggingAction.RoleChanged,
        actorId: "actor-1",
        entity: "Role",
        id: "role-1",
        before: { name: "Old" },
        after: { name: "New" },
      },
      transaction
    );

    expect(create).toHaveBeenCalledWith(
      {
        action: LoggingAction.RoleChanged,
        playerId: "actor-1",
        meta: {
          entity: "Role",
          id: "role-1",
          actorId: "actor-1",
          before: { name: "Old" },
          after: { name: "New" },
          requestId: null,
        },
      },
      { transaction }
    );
  });

  it("adds the request id", async () => {
    await RequestContext.run("req-7", () =>
      AuditService.record(
        { action: LoggingAction.RecordDeleted, actorId: "actor-1", entity: "Club", id: "club-1" },
        transaction
      )
    );

    expect(create.mock.calls[0][0].meta).toMatchObject({ requestId: "req-7" });
  });

  it("does not link the entry to a profile deleted in the same transaction", async () => {
    await AuditService.record(
      { action: LoggingAction.RecordDeleted, actorId: "p-1", entity: "Player", id: "p-1" },
      transaction
    );

    expect(create.mock.calls[0][0]).toMatchObject({
      playerId: undefined,
      meta: { actorId: "p-1", entity: "Player", id: "p-1" },
    });
  });

  it("links a change a player made to their own profile", async () => {
    await AuditService.record(
      { action: LoggingAction.ClaimChanged, actorId: "p-1", entity: "Player", id: "p-1" },
      transaction
    );

    expect(create.mock.calls[0][0]).toMatchObject({ playerId: "p-1" });
  });

  it("writes an entry without an actor (a change made by a job)", async () => {
    await AuditService.record(
      { action: LoggingAction.RecordRestored, entity: "Club", id: "club-1" },
      transaction
    );

    expect(create.mock.calls[0][0]).toMatchObject({
      playerId: undefined,
      meta: { actorId: null, before: null, after: null },
    });
  });

  it("writes several entries in one insert", async () => {
    await RequestContext.run("req-8", () =>
      AuditService.recordMany(
        [
          { action: LoggingAction.RecordDeleted, actorId: "a", entity: "Team", id: "t-1" },
          { action: LoggingAction.RecordDeleted, actorId: "a", entity: "Team", id: "t-2" },
        ],
        transaction
      )
    );

    expect(create).not.toHaveBeenCalled();
    expect(bulkCreate).toHaveBeenCalledTimes(1);
    const [rows, options] = bulkCreate.mock.calls[0];
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ playerId: "a", meta: { id: "t-2", requestId: "req-8" } });
    expect(options).toEqual({ transaction });
  });

  it("writes nothing for an empty list", async () => {
    await AuditService.recordMany([], transaction);

    expect(bulkCreate).not.toHaveBeenCalled();
  });
});
