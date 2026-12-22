import { Logging } from "@badman/backend-database";
import { RequestContext } from "@badman/backend-logging";
import { LoggingAction } from "@badman/utils";
import { Transaction } from "sequelize";
import { AuditService } from "./audit.service";

describe("AuditService (BAD-473)", () => {
  const transaction = {} as Transaction;
  let create: jest.SpyInstance;

  beforeEach(() => {
    create = jest.spyOn(Logging, "create").mockResolvedValue({} as Logging);
  });

  afterEach(() => jest.restoreAllMocks());

  it("writes the entry in the change's transaction", async () => {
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

  it("keeps the actor in meta, so the entry still names them after their profile is removed", async () => {
    await AuditService.record(
      { action: LoggingAction.ClaimChanged, actorId: "actor-1", entity: "Player", id: "p-2" },
      transaction
    );

    expect(create.mock.calls[0][0].meta).toMatchObject({ actorId: "actor-1" });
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

  it("has the actions BAD-475 needs", () => {
    expect(LoggingAction.RecordRestored).toBe("RecordRestored");
  });
});
