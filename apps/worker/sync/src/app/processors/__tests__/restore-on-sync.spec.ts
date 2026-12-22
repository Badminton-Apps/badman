import "reflect-metadata";
import * as database from "@badman/backend-database";
import {
  Club,
  EventCompetition,
  EventTournament,
  Logging,
  Player,
  Team,
  softDelete,
  SoftDeletableEntity,
} from "@badman/backend-database";
import { LoggingAction, SubEventTypeEnum } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { CompetitionSyncEntryProcessor } from "../sync-events/competition-sync/processors/entry";
import { CompetitionSyncEventProcessor } from "../sync-events/competition-sync/processors/event";
import { CompetitionSyncPlayerProcessor } from "../sync-events/competition-sync/processors/player";
import { TournamentSyncEventProcessor } from "../sync-events/tournament-sync/processors/event";
import { TournamentSyncPlayerProcessor } from "../sync-events/tournament-sync/processors/player";
import { EventTournamentProcessor } from "../sync-events-v2/tournament/processors/event.processor";
import { GameTournamentProcessor } from "../sync-events-v2/tournament/processors/game.processor";
import { TwizzitSyncer } from "../sync-twizzit/sync-twizzit";

/**
 * BAD-475 (T062): a sync that finds a record the federation still has, but that is soft
 * deleted in Badman, restores it with a RecordRestored audit entry instead of creating a
 * duplicate. Real models on an in-memory SQLite database; Visual is faked.
 */
describe("sync restores deleted records (BAD-475)", () => {
  let sequelize: Sequelize;
  const logger = new Logger("test");

  beforeAll(async () => {
    const models = Object.values(database).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
  });

  afterAll(() => sequelize.close());

  beforeEach(async () => {
    jest.spyOn(Logger.prototype, "debug").mockImplementation();
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    await Logging.destroy({ where: {}, truncate: true });
    for (const model of [Team, Club, Player, EventCompetition, EventTournament]) {
      await (model as unknown as typeof Club).destroy({ where: {}, force: true });
    }
  });

  afterEach(() => jest.restoreAllMocks());

  const remove = (entity: SoftDeletableEntity, id: string) =>
    sequelize.transaction((t) => softDelete(entity, [id], undefined, t));

  const restoredEntries = () =>
    Logging.findAll({ where: { action: LoggingAction.RecordRestored } });

  /** The one RecordRestored entry: for this record, without an actor, by the sync. */
  const expectRestoredBySync = async (entity: SoftDeletableEntity, id: string) => {
    const entries = await restoredEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].playerId).toBeNull();
    expect(entries[0].meta).toMatchObject({ entity, id, after: { restoredBy: "sync" } });
  };

  describe.each([
    ["competition", CompetitionSyncPlayerProcessor],
    ["tournament", TournamentSyncPlayerProcessor],
  ])("%s player step", (_, Processor) => {
    const visual = {
      getPlayers: jest
        .fn()
        .mockResolvedValue([
          { MemberID: "50001", Firstname: "Ann", Lastname: "Smash", GenderID: 2 },
        ]),
    };

    it("restores a deleted player found by member id and creates none", async () => {
      const player = await Player.create({
        firstName: "Ann",
        lastName: "Smash",
        memberId: "50001",
      });
      await remove("Player", player.id);

      const map = await sequelize.transaction((transaction) =>
        new Processor({ Code: "1" } as never, visual as never, { transaction, logger }).process()
      );

      expect(map.get("50001")?.id).toBe(player.id);
      expect(await Player.findByPk(player.id)).not.toBeNull();
      expect(await Player.count({ paranoid: false })).toBe(1);
      expect(await restoredEntries()).toHaveLength(1);
    });

    it("prefers the active player when a deleted one has the same member id", async () => {
      const deleted = await Player.create({ firstName: "Old", lastName: "One", memberId: "50001" });
      await remove("Player", deleted.id);
      const active = await Player.create({
        firstName: "Ann",
        lastName: "Smash",
        memberId: "50001",
      });

      const map = await sequelize.transaction((transaction) =>
        new Processor({ Code: "1" } as never, visual as never, { transaction, logger }).process()
      );

      expect(map.get("50001")?.id).toBe(active.id);
      expect(await Player.findByPk(deleted.id)).toBeNull();
      expect(await restoredEntries()).toHaveLength(0);
    });
  });

  it("competition event step restores a deleted event instead of creating one", async () => {
    const event = await EventCompetition.create({
      name: "Liga",
      season: 2026,
      visualCode: "77",
      type: "LIGA",
      official: true,
    } as never);
    await remove("EventCompetition", event.id);

    const result = await sequelize.transaction((transaction) =>
      new CompetitionSyncEventProcessor({ Name: "Liga", Code: "77" } as never, {} as never, {
        transaction,
        logger,
      }).process()
    );

    expect(result.existed).toBe(true);
    expect(result.event.id).toBe(event.id);
    expect(await EventCompetition.findByPk(event.id)).not.toBeNull();
    expect(await EventCompetition.count({ paranoid: false })).toBe(1);
    expect(await restoredEntries()).toHaveLength(1);
  });

  it("tournament event step restores a deleted event instead of creating one", async () => {
    const event = await EventTournament.create({ name: "Open", visualCode: "88" });
    await remove("EventTournament", event.id);

    const result = await sequelize.transaction((transaction) =>
      new TournamentSyncEventProcessor({ Name: "Open", Code: "88" } as never, {} as never, {
        transaction,
        logger,
      }).process()
    );

    expect(result.event.id).toBe(event.id);
    expect(await EventTournament.findByPk(event.id)).not.toBeNull();
    expect(await EventTournament.count({ paranoid: false })).toBe(1);
    await expectRestoredBySync("EventTournament", event.id);
  });

  describe("entry step", () => {
    type EntrySteps = {
      _getClubByNumber(number: number): Promise<Club | null>;
      _findOrCreateTeamForClub(
        club: Club,
        type: SubEventTypeEnum,
        teamNumber: number | undefined,
        season: number,
        name: string
      ): Promise<Team | undefined>;
    };
    const entrySteps = (transaction: unknown) =>
      new CompetitionSyncEntryProcessor({ Code: "1" } as never, {} as never, {
        transaction: transaction as never,
        logger,
      }) as unknown as EntrySteps;

    it("restores a deleted club found by club number", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });
      await remove("Club", club.id);

      const found = await sequelize.transaction((t) => entrySteps(t)._getClubByNumber(30001));

      expect(found?.id).toBe(club.id);
      expect(await Club.findByPk(club.id)).not.toBeNull();
      await expectRestoredBySync("Club", club.id);
    });

    it("restores a deleted team of the season instead of creating one", async () => {
      const club = await Club.create({ name: "Smash", clubId: 30001 });
      const team = await Team.create({
        clubId: club.id,
        season: 2026,
        teamNumber: 1,
        type: SubEventTypeEnum.MX,
      });
      await remove("Team", team.id);

      const found = await sequelize.transaction((t) =>
        entrySteps(t)._findOrCreateTeamForClub(club, SubEventTypeEnum.MX, 1, 2026, team.name ?? "")
      );

      expect(found?.id).toBe(team.id);
      expect(await Team.findByPk(team.id)).not.toBeNull();
      expect(await Team.count({ paranoid: false })).toBe(1);
      await expectRestoredBySync("Team", team.id);
    });
  });

  describe("v2 tournament game step", () => {
    const getPlayer = (xml: unknown, transaction: unknown) =>
      (
        Object.assign(Object.create(GameTournamentProcessor.prototype), { logger }) as {
          _getPlayer(xml: unknown, transaction: unknown): Promise<Player | undefined>;
        }
      )._getPlayer(xml, transaction);

    it("restores a deleted player found by member id", async () => {
      const player = await Player.create({
        firstName: "Ann",
        lastName: "Smash",
        memberId: "50002",
      });
      await remove("Player", player.id);

      const found = await sequelize.transaction((t) =>
        getPlayer({ MemberID: 50002, Firstname: "Ann", Lastname: "Smash" }, t)
      );

      expect(found?.id).toBe(player.id);
      expect(await Player.findByPk(player.id)).not.toBeNull();
      await expectRestoredBySync("Player", player.id);
    });

    it("restores within the job's transaction, so a rolled back job leaves the player deleted", async () => {
      const player = await Player.create({
        firstName: "Ann",
        lastName: "Smash",
        memberId: "50002",
      });
      await remove("Player", player.id);

      const t = await sequelize.transaction();
      await getPlayer({ MemberID: 50002 }, t);
      await t.rollback();

      expect(await Player.findByPk(player.id)).toBeNull();
      expect(await restoredEntries()).toHaveLength(0);
    });
  });

  it("v2 tournament event step restores a deleted event found by code", async () => {
    const event = await EventTournament.create({ name: "Open", visualCode: "88" });
    await remove("EventTournament", event.id);
    const visual = {
      getTournament: jest.fn().mockResolvedValue({
        Name: "Open",
        Code: "88",
        Number: "1",
        StartDate: "2026-05-01",
        EndDate: "2026-05-02",
      }),
      getSubEvents: jest.fn().mockResolvedValue([]),
    };

    await sequelize.transaction(async (transaction) => {
      const processor = new EventTournamentProcessor(
        { getTransaction: jest.fn().mockResolvedValue(transaction) } as never,
        visual as never,
        { add: jest.fn() } as never
      );
      await processor.ProcessSyncTournamentEvent({
        data: { transactionId: "t", eventCode: "88", options: {} },
      } as never);
    });

    expect(await EventTournament.findByPk(event.id)).not.toBeNull();
    expect(await EventTournament.count({ paranoid: false })).toBe(1);
    await expectRestoredBySync("EventTournament", event.id);
  });

  it("Twizzit restores a deleted player found by member id and creates none", async () => {
    const player = await Player.create({ firstName: "Ann", lastName: "Smash", memberId: "50003" });
    await remove("Player", player.id);
    const twizzit = {
      getContacts: jest.fn().mockResolvedValue({
        data: [
          {
            name: "Ann Smash",
            "extra-field-values": [
              { extraField: { name: { EN: "OLDID" } }, value: { value: "50003" } },
            ],
          },
        ],
      }),
    };
    // The flag reset is raw SQL on "Players", a table SQLite knows as "public.Players".
    const query = sequelize.query.bind(sequelize);
    jest
      .spyOn(sequelize, "query")
      .mockImplementation(((sql: string, options: never) =>
        `${sql}`.startsWith('UPDATE "Players"')
          ? Promise.resolve([[], 0])
          : query(sql, options)) as never);
    const syncer = new TwizzitSyncer(twizzit as never, sequelize);
    jest
      .spyOn(syncer.processor, "getData")
      .mockImplementation(((step: string) =>
        step === syncer.STEP_ORGANISATIONS
          ? { organisations: [{ id: "1" }] }
          : { memberships: [{ "contact-id": 1 }] }) as never);

    await sequelize.transaction((transaction) =>
      (syncer as unknown as { processContacts(): { executeStep(args: unknown): Promise<boolean> } })
        .processContacts()
        .executeStep({ transaction })
    );

    const restored = await Player.findByPk(player.id);
    expect(restored?.competitionPlayer).toBe(true);
    expect(await Player.count({ paranoid: false })).toBe(1);
    await expectRestoredBySync("Player", player.id);
  });

  it("a conflict leaves the record deleted, logs it as an error and the sync carries on", async () => {
    const deleted = await Player.create({
      firstName: "Ann",
      lastName: "Smash",
      memberId: "50001",
      sub: "auth0|ann",
    });
    await remove("Player", deleted.id);
    // An active player has taken the login of the deleted one since.
    await Player.create({
      firstName: "Other",
      lastName: "Login",
      memberId: "60001",
      sub: "auth0|ann",
    });
    const error = jest.spyOn(logger, "error").mockImplementation();
    const visual = {
      getPlayers: jest.fn().mockResolvedValue([
        { MemberID: "50001", Firstname: "Ann", Lastname: "Smash", GenderID: 2 },
        { MemberID: "50009", Firstname: "New", Lastname: "Player", GenderID: 1 },
      ]),
    };

    const map = await sequelize.transaction((transaction) =>
      new CompetitionSyncPlayerProcessor({ Code: "1" } as never, visual as never, {
        transaction,
        logger,
      }).process()
    );

    expect(await Player.findByPk(deleted.id)).toBeNull();
    expect(map.get("50001")?.id).toBe(deleted.id);
    // the rest of the step ran: the new player exists
    expect(map.get("50009")?.id).toBeDefined();
    expect(await restoredEntries()).toHaveLength(0);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`Player ${deleted.id} stay deleted`)
    );
  });
});
