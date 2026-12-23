import { expectRequiresAny } from "@badman/backend-authorization";
import {
  AuditService,
  Club,
  EventCompetition,
  EventTournament,
  Location,
  Player,
  SubEventCompetition,
  SubEventTournament,
  Team,
} from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { Test, TestingModule } from "@nestjs/testing";
import { GraphQLError } from "graphql";
import { Op, UniqueConstraintError } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { ErrorCode } from "../../utils";
import { DeletedRecordEntity } from "./deleted-record.object";
import { SoftDeleteResolver } from "./soft-delete.resolver";

const ID = "11111111-2222-4333-8444-555555555555";
const DELETED_AT = new Date("2026-12-01T10:00:00Z");

describe("SoftDeleteResolver (BAD-475)", () => {
  let resolver: SoftDeleteResolver;
  let transaction: { commit: jest.Mock; rollback: jest.Mock };
  let audit: jest.SpyInstance;
  const admin = {
    id: "admin-uuid",
    hasAnyPermission: jest.fn().mockResolvedValue(true),
  } as unknown as Player;
  /** A global admin who holds only these claims. */
  const holding = (...claims: string[]) =>
    ({
      id: "admin-uuid",
      hasAnyPermission: jest.fn(async (asked: string[]) => asked.some((c) => claims.includes(c))),
    }) as unknown as Player;

  beforeEach(async () => {
    transaction = { commit: jest.fn(), rollback: jest.fn() };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SoftDeleteResolver,
        { provide: Sequelize, useValue: { transaction: jest.fn().mockResolvedValue(transaction) } },
      ],
    }).compile();
    resolver = module.get(SoftDeleteResolver);
    audit = jest.spyOn(AuditService, "record").mockResolvedValue(undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("restoreClub", () => {
    const deletedClub = () => {
      const reloaded = { id: ID, name: "Smash" };
      return {
        id: ID,
        name: "Smash",
        clubId: 30001,
        deletedAt: DELETED_AT,
        deletedById: "remover-uuid",
        reload: jest.fn().mockResolvedValue(reloaded),
      } as unknown as Club;
    };

    it("restores a deleted club with an audit entry and returns it", async () => {
      jest.spyOn(Club, "findByPk").mockResolvedValue(deletedClub());
      const findActive = jest.spyOn(Club, "findOne").mockResolvedValue(null);
      const update = jest.spyOn(Club, "update").mockResolvedValue([1] as never);

      await expect(resolver.restoreClub(admin, ID)).resolves.toEqual({ id: ID, name: "Smash" });

      expect(Club.findByPk).toHaveBeenCalledWith(ID, { paranoid: false, transaction });
      // An active club with the same number is looked for among active clubs only.
      expect(findActive).toHaveBeenCalledWith({
        attributes: ["id"],
        where: { clubId: 30001 },
        transaction,
      });
      expect(update).toHaveBeenCalledWith(
        { deletedAt: null, deletedById: null },
        expect.objectContaining({ paranoid: false, transaction, hooks: false })
      );
      expect(audit).toHaveBeenCalledWith(
        {
          action: LoggingAction.RecordRestored,
          actorId: "admin-uuid",
          entity: "Club",
          id: ID,
          before: { deletedAt: DELETED_AT, deletedById: "remover-uuid" },
        },
        transaction
      );
      expect(audit.mock.invocationCallOrder[0]).toBeLessThan(
        transaction.commit.mock.invocationCallOrder[0]
      );
    });

    it.each([
      ["an unknown id", null],
      ["an active club", { id: ID, deletedAt: null }],
    ])("answers NOT_FOUND for %s and rolls back", async (_, found) => {
      jest.spyOn(Club, "findByPk").mockResolvedValue(found as Club | null);
      const update = jest.spyOn(Club, "update");

      const err = await resolver.restoreClub(admin, ID).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect(err.extensions).toEqual({ code: ErrorCode.NOT_FOUND, entity: "Club", id: ID });
      expect(update).not.toHaveBeenCalled();
      expect(transaction.rollback).toHaveBeenCalledTimes(1);
      expect(audit).not.toHaveBeenCalled();
    });

    it("answers RESTORE_CONFLICT when an active club has its number, without a write", async () => {
      jest.spyOn(Club, "findByPk").mockResolvedValue(deletedClub());
      jest.spyOn(Club, "findOne").mockResolvedValue({ id: "active-club" } as Club);
      const update = jest.spyOn(Club, "update");

      const err = await resolver.restoreClub(admin, ID).catch((e) => e);

      expect(err.extensions).toEqual({ code: ErrorCode.RESTORE_CONFLICT, entity: "Club", id: ID });
      expect(update).not.toHaveBeenCalled();
      expect(audit).not.toHaveBeenCalled();
      expect(transaction.rollback).toHaveBeenCalledTimes(1);
    });

    it("keeps a committed restore when reading the record back fails", async () => {
      const club = deletedClub();
      (club.reload as jest.Mock).mockRejectedValue(new Error("connection lost"));
      jest.spyOn(Club, "findByPk").mockResolvedValue(club);
      jest.spyOn(Club, "findOne").mockResolvedValue(null);
      jest.spyOn(Club, "update").mockResolvedValue([1] as never);

      await expect(resolver.restoreClub(admin, ID)).rejects.toThrow("connection lost");

      expect(transaction.commit).toHaveBeenCalledTimes(1);
      expect(transaction.rollback).not.toHaveBeenCalled();
    });

    it("answers RESTORE_CONFLICT when an active club took its key, and rolls back", async () => {
      jest.spyOn(Club, "findByPk").mockResolvedValue(deletedClub());
      jest.spyOn(Club, "findOne").mockResolvedValue(null);
      jest.spyOn(Club, "update").mockRejectedValue(new UniqueConstraintError({}));

      const err = await resolver.restoreClub(admin, ID).catch((e) => e);

      expect(err).toBeInstanceOf(GraphQLError);
      expect(err.extensions).toEqual({ code: ErrorCode.RESTORE_CONFLICT, entity: "Club", id: ID });
      expect(transaction.rollback).toHaveBeenCalledTimes(1);
      expect(transaction.commit).not.toHaveBeenCalled();
    });

    it("refuses an id that is not a UUID", async () => {
      const err = await resolver.restoreClub(admin, "smash").catch((e) => e);

      expect(err.extensions).toMatchObject({ code: ErrorCode.BAD_USER_INPUT, field: "id" });
    });
  });

  it.each([
    ["restorePlayer", Player, "Player"],
    ["restoreTeam", Team, "Team"],
    ["restoreLocation", Location, "Location"],
    ["restoreEventCompetition", EventCompetition, "EventCompetition"],
    ["restoreEventTournament", EventTournament, "EventTournament"],
  ] as const)("%s restores its own type", async (method, model, entity) => {
    const record = { id: ID, deletedAt: DELETED_AT, reload: jest.fn().mockResolvedValue("back") };
    jest.spyOn(model as typeof Club, "findByPk").mockResolvedValue(record as never);
    const update = jest.spyOn(model as typeof Club, "update").mockResolvedValue([1] as never);
    // An event's tree comes back with it (BAD-506, tested in backend-database): no tree here.
    for (const subEvent of [SubEventCompetition, SubEventTournament]) {
      jest.spyOn(subEvent as unknown as typeof Club, "findAll").mockResolvedValue([]);
      jest.spyOn(subEvent as unknown as typeof Club, "update").mockResolvedValue([0] as never);
    }

    await expect(resolver[method](admin, ID)).resolves.toBe("back");

    expect(update).toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ entity, id: ID }), transaction);
  });

  it("restorePlayer answers RESTORE_CONFLICT when an active player has the member id", async () => {
    jest
      .spyOn(Player, "findByPk")
      .mockResolvedValue({ id: ID, memberId: "50001", deletedAt: DELETED_AT } as never);
    const findActive = jest
      .spyOn(Player, "findOne")
      .mockResolvedValue({ id: "active-player" } as Player);
    const update = jest.spyOn(Player, "update");

    const err = await resolver.restorePlayer(admin, ID).catch((e) => e);

    expect(findActive).toHaveBeenCalledWith({
      attributes: ["id"],
      where: { memberId: "50001" },
      transaction,
    });
    expect(err.extensions).toEqual({ code: ErrorCode.RESTORE_CONFLICT, entity: "Player", id: ID });
    expect(update).not.toHaveBeenCalled();
  });

  describe("deletedRecords", () => {
    it("lists deleted records of one type, most recent first, with what tells them apart", async () => {
      const findAndCountAll = jest.spyOn(Player, "findAndCountAll").mockResolvedValue({
        count: 1,
        rows: [
          {
            id: ID,
            firstName: "Ann",
            lastName: "Smash",
            memberId: "50001",
            deletedAt: DELETED_AT,
            deletedById: "remover-uuid",
          },
        ],
      } as never);

      const page = await resolver.deletedRecords(admin, DeletedRecordEntity.PLAYER, 500, 10);

      expect(findAndCountAll).toHaveBeenCalledWith({
        where: { deletedAt: { [Op.ne]: null } },
        paranoid: false,
        order: [["deletedAt", "DESC"]],
        limit: 100,
        offset: 10,
      });
      expect(page).toEqual({
        count: 1,
        rows: [
          {
            entity: DeletedRecordEntity.PLAYER,
            id: ID,
            name: "Ann Smash",
            detail: "50001",
            deletedAt: DELETED_AT,
            deletedById: "remover-uuid",
          },
        ],
      });
    });

    it("shows a club's number next to its name", async () => {
      jest.spyOn(Club, "findAndCountAll").mockResolvedValue({
        count: 1,
        rows: [{ id: ID, name: "Smash", clubId: 30001, deletedAt: DELETED_AT }],
      } as never);

      const page = await resolver.deletedRecords(admin, DeletedRecordEntity.CLUB);

      expect(page.rows[0]).toMatchObject({ name: "Smash", detail: "30001", deletedById: null });
      expect((Club.findAndCountAll as jest.Mock).mock.calls[0][0]).toMatchObject({
        limit: 50,
        offset: 0,
      });
    });
  });

  describe("authorization (global admins only)", () => {
    it.each([
      ["restoreClub", "remove:club"],
      ["restorePlayer", "delete:player"],
      ["restoreTeam", "edit-any:club"],
      ["restoreLocation", "edit-any:club"],
      ["restoreEventCompetition", "delete:competition"],
      ["restoreEventTournament", "delete-any:tournament"],
    ] as const)("%s needs %s", async (method, permission) => {
      await expectRequiresAny(SoftDeleteResolver, method, [permission], {
        refused: ["club-1_edit:club"],
      });
    });

    it.each([
      [DeletedRecordEntity.CLUB, "remove:club"],
      [DeletedRecordEntity.PLAYER, "delete:player"],
      [DeletedRecordEntity.TEAM, "edit-any:club"],
      [DeletedRecordEntity.LOCATION, "edit-any:club"],
      [DeletedRecordEntity.EVENT_COMPETITION, "delete:competition"],
      [DeletedRecordEntity.EVENT_TOURNAMENT, "delete-any:tournament"],
    ] as const)(
      "deletedRecords of %s needs %s, the claim that restores them",
      async (entity, claim) => {
        const other = claim === "delete:competition" ? "delete:player" : "delete:competition";
        const err = await resolver.deletedRecords(holding(other), entity).catch((e) => e);
        expect(err).toBeInstanceOf(GraphQLError);
        expect(err.extensions).toEqual({ code: ErrorCode.PERMISSION_DENIED });

        const model = { Club, Player, Team, Location, EventCompetition, EventTournament }[
          entity
        ] as unknown as typeof Club;
        jest.spyOn(model, "findAndCountAll").mockResolvedValue({ count: 0, rows: [] } as never);
        await expect(resolver.deletedRecords(holding(claim), entity)).resolves.toEqual({
          count: 0,
          rows: [],
        });
      }
    );

    it("deletedRecords lets any of the global delete claims past the decorator", async () => {
      await expectRequiresAny(
        SoftDeleteResolver,
        "deletedRecords",
        [
          "remove:club",
          "delete:player",
          "edit-any:club",
          "delete:competition",
          "delete-any:tournament",
        ],
        { refused: ["club-1_edit:club"] }
      );
    });
  });
});
