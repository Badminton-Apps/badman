import "reflect-metadata";
import * as db from "@badman/backend-database";
import { Club, ClubPlayerMembership, Logging, Player, softDelete } from "@badman/backend-database";
import { ClubMembershipType, LoggingAction } from "@badman/utils";
import { Logger } from "@nestjs/common";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { MembersRolePerGroupData, UpdateRankingService } from "./update-ranking.service";

/**
 * The ranking upload (members role per group) creates the players it does not know. A player
 * the file still has but who was soft deleted is restored instead of created again next to the
 * deleted one (BAD-475, FR-024), like the ranking sync.
 */
describe("UpdateRankingService with deleted players (BAD-475)", () => {
  let sequelize: Sequelize;
  let service: UpdateRankingService;

  const row = (memberId: string, firstName: string): MembersRolePerGroupData =>
    ({ memberId, firstName, lastName: "Smash", gender: "V", role: "Recreant" }) as never;

  beforeAll(async () => {
    const models = Object.values(db).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
    service = new UpdateRankingService(sequelize);
  });

  afterAll(() => sequelize.close());

  it("restores a deleted player, keeps an active one, and creates only unknown players", async () => {
    const active = await Player.create({ firstName: "Ann", lastName: "Smash", memberId: "1" });
    const deletedNextToActive = await Player.create({
      firstName: "Anne",
      lastName: "Smash",
      memberId: "1",
    });
    const deleted = await Player.create({ firstName: "Bea", lastName: "Smash", memberId: "2" });
    await sequelize.transaction((t) =>
      softDelete("Player", [deletedNextToActive.id, deleted.id], "admin-1", t)
    );

    await service.processFileUpload([row("1", "Ann"), row("2", "Bea"), row("3", "Cas")], {
      rankingDate: new Date("2026-06-10"),
      rankingSystemId: "system-1",
      createNewPlayers: true,
    });

    const all = await Player.findAll({ paranoid: false, order: [["memberId", "ASC"]] });
    const byMember = (memberId: string) => all.filter((p) => p.memberId === memberId);
    // the active player keeps the member id; the deleted one next to it stays deleted
    expect(byMember("1").map((p) => [p.id, p.deletedAt ?? null])).toEqual(
      expect.arrayContaining([
        [active.id, null],
        [deletedNextToActive.id, expect.any(Date)],
      ])
    );
    // the deleted player is back, not created again
    expect(byMember("2").map((p) => [p.id, p.deletedAt ?? null])).toEqual([[deleted.id, null]]);
    expect(byMember("3")).toHaveLength(1);

    const restored = await Logging.findAll({ where: { action: LoggingAction.RecordRestored } });
    expect(restored.map((l) => (l.meta as { id?: string }).id)).toEqual([deleted.id]);
  });
});

/**
 * The members import (updateClubs) sees memberships at deleted clubs too: it ends them when the
 * player plays for another club. It matches clubs by name, which is too weak to undo a deliberate
 * delete, so a deleted club it matches stays deleted and gets no new membership; only the
 * competition sync, which matches on the federation club number, restores clubs (BAD-475).
 */
describe("UpdateRankingService club memberships with deleted clubs (BAD-475)", () => {
  let sequelize: Sequelize;
  let service: UpdateRankingService;

  const row = (memberId: string, clubName: string): MembersRolePerGroupData =>
    ({
      memberId,
      firstName: "Ann",
      lastName: "Smash",
      gender: "V",
      role: "Recreant",
      clubName,
      startdate: new Date("2026-07-01"),
    }) as never;
  const options = {
    rankingDate: new Date("2026-06-10"),
    rankingSystemId: "system-1",
    updateClubs: true,
  };

  beforeAll(async () => {
    const models = Object.values(db).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
    service = new UpdateRankingService(sequelize);
  });

  afterAll(() => sequelize.close());

  it("ends an open membership at a deleted club when the player plays for another club", async () => {
    const player = await Player.create({ firstName: "Ann", lastName: "Smash", memberId: "10" });
    const deletedClub = await Club.create({ name: "Old Club", clubId: 9001 });
    const newClub = await Club.create({ name: "New Club", clubId: 9002 });
    await ClubPlayerMembership.create({
      playerId: player.id,
      clubId: deletedClub.id,
      start: new Date("2020-07-01"),
      membershipType: ClubMembershipType.NORMAL,
      confirmed: true,
    } as never);
    await ClubPlayerMembership.create({
      playerId: player.id,
      clubId: newClub.id,
      start: new Date("2026-07-01"),
      membershipType: ClubMembershipType.NORMAL,
      confirmed: true,
    } as never);
    await sequelize.transaction((t) => softDelete("Club", [deletedClub.id], "admin-1", t));

    await service.processFileUpload([row("10", "New Club")], options);

    const atDeleted = await ClubPlayerMembership.findOne({
      where: { playerId: player.id, clubId: deletedClub.id },
    });
    // the day before the start date in the file
    expect(atDeleted?.end).toEqual(new Date("2026-06-30"));
  });

  it("does not restore a deleted club matched by name, creates no membership there, and logs it once", async () => {
    const first = await Player.create({ firstName: "Bea", lastName: "Smash", memberId: "11" });
    const second = await Player.create({ firstName: "Cas", lastName: "Smash", memberId: "12" });
    const club = await Club.create({ name: "Back Club", clubId: 9003 });
    await sequelize.transaction((t) => softDelete("Club", [club.id], "admin-1", t));
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);

    await service.processFileUpload([row("11", "Back Club"), row("12", "Back Club")], options);

    const reloaded = await Club.findByPk(club.id, { paranoid: false });
    expect(reloaded?.deletedAt).toEqual(expect.any(Date));
    const memberships = await ClubPlayerMembership.findAll({
      where: { playerId: [first.id, second.id], clubId: club.id },
    });
    expect(memberships).toHaveLength(0);
    const aboutClub = error.mock.calls.filter(([message]) => String(message).includes(club.id));
    expect(aboutClub).toHaveLength(1);
    error.mockRestore();
  });
});
