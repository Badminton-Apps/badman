import "reflect-metadata";
import { Club, connectIntegrationDb, Logging, Player, softDelete } from "@badman/backend-database";
import { LoggingAction } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { CompetitionSyncEntryProcessor } from "../sync-events/competition-sync/processors/entry";
import { CompetitionSyncPlayerProcessor } from "../sync-events/competition-sync/processors/player";

/**
 * BAD-475 against a real Postgres: the competition sync restores a deleted player and a
 * deleted club the federation still has, instead of creating duplicates, and writes the
 * RecordRestored entries in the sync's transaction. Run the migrations on the dev database
 * first. Opt-in (RUN_INTEGRATION_TESTS=1) and local only. Rows are tagged `bad475-sync-`;
 * leftovers of a crashed run are removed at the start.
 */
const TAG = "bad475-sync-";
const MEMBER_ID = "bad475-sync-50001";
const CLUB_NUMBER = 947_601;

const sequelize: Sequelize | null = connectIntegrationDb("Restore on sync integration tests");
const describeOrSkip = sequelize ? describe : describe.skip;

async function removeTagged() {
  const players = await Player.findAll({ where: { memberId: MEMBER_ID }, paranoid: false });
  const clubs = await Club.findAll({
    where: { name: { [Op.like]: `${TAG}%` } },
    paranoid: false,
  });
  const ids = [...players, ...clubs].map((r) => r.id);
  if (ids.length > 0) {
    await sequelize?.query(`DELETE FROM system."Logs" WHERE "meta"->>'id' IN (:ids)`, {
      replacements: { ids },
    });
  }
  await Player.destroy({ where: { id: players.map((p) => p.id) }, force: true, hooks: false });
  await Club.destroy({ where: { id: clubs.map((c) => c.id) }, force: true, hooks: false });
}

describeOrSkip("sync restores deleted records on Postgres (BAD-475)", () => {
  const logger = new Logger("test");

  beforeAll(async () => {
    await sequelize?.authenticate();
    await removeTagged();
  });

  afterEach(() => removeTagged());

  afterAll(async () => {
    await removeTagged();
    await sequelize?.close();
  });

  it("restores a deleted player the federation still has", async () => {
    const player = await Player.create({
      firstName: `${TAG}Ann`,
      lastName: "Smash",
      memberId: MEMBER_ID,
    });
    await sequelize?.transaction((t) => softDelete("Player", [player.id], undefined, t));
    const visual = {
      getPlayers: jest
        .fn()
        .mockResolvedValue([
          { MemberID: MEMBER_ID, Firstname: `${TAG}Ann`, Lastname: "Smash", GenderID: 2 },
        ]),
    };

    const map = await sequelize?.transaction((transaction) =>
      new CompetitionSyncPlayerProcessor({ Code: "1" } as never, visual as never, {
        transaction,
        logger,
      }).process()
    );

    expect(map?.get(MEMBER_ID)?.id).toBe(player.id);
    expect(await Player.count({ where: { memberId: MEMBER_ID }, paranoid: false })).toBe(1);
    expect(await Player.findByPk(player.id)).not.toBeNull();
    const entries = await Logging.findAll({
      where: {
        action: LoggingAction.RecordRestored,
        [Op.and]: [Sequelize.literal(`"meta"->>'id' = '${player.id}'`)],
      },
    });
    expect(entries).toHaveLength(1);
  });

  it("restores a deleted club found by its federation number", async () => {
    const club = await Club.create({ name: `${TAG}Smash`, clubId: CLUB_NUMBER });
    await sequelize?.transaction((t) => softDelete("Club", [club.id], undefined, t));

    const found = await sequelize?.transaction((transaction) =>
      (
        new CompetitionSyncEntryProcessor({ Code: "1" } as never, {} as never, {
          transaction,
          logger,
        }) as unknown as { _getClubByNumber(n: number): Promise<Club | null> }
      )._getClubByNumber(CLUB_NUMBER)
    );

    expect(found?.id).toBe(club.id);
    expect(await Club.findByPk(club.id)).not.toBeNull();
  });
});
