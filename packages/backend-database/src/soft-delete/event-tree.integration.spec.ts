import "reflect-metadata";
import { LevelType, SubEventTypeEnum } from "@badman/utils";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { connectIntegrationDb } from "../_testing/integration-db";
import { slugifyModels } from "../database.module";
import {
  DrawCompetition,
  EncounterCompetition,
  EventCompetition,
  EventEntry,
  Game,
  GamePlayerMembership,
  Player,
  RankingPoint,
  RankingSystem,
  SubEventCompetition,
} from "../models";
import { restoreDeleted, softDelete } from "./soft-delete";

/**
 * BAD-506 against a real Postgres, with the migration `20261223120000-soft_delete_event_tree`
 * applied: removing a competition hides its tree with the event's own "deletedAt" (a timestamp
 * with microseconds in Postgres, so the restore must still match it), its games drop out of the
 * reads the ranking uses, and a restore brings everything back. Opt-in (RUN_INTEGRATION_TESTS=1)
 * and local only. Every row is tagged `bad506-`; leftovers of a crashed run are removed first.
 */
const TAG = "bad506-";

const sequelize: Sequelize | null = connectIntegrationDb("Event tree integration tests");
const describeOrSkip = sequelize ? describe : describe.skip;

async function removeTagged() {
  const events = await EventCompetition.findAll({
    where: { name: { [Op.like]: `${TAG}%` } },
    paranoid: false,
  });
  const eventIds = events.map((e) => e.id);
  if (eventIds.length > 0) {
    const subEvents = await SubEventCompetition.findAll({
      where: { eventId: eventIds },
      paranoid: false,
    });
    const draws = await DrawCompetition.findAll({
      where: { subeventId: subEvents.map((s) => s.id) },
      paranoid: false,
    });
    const encounters = await EncounterCompetition.findAll({
      where: { drawId: draws.map((d) => d.id) },
      paranoid: false,
    });
    // Games and entries have no foreign key to their parents; points and memberships cascade.
    await Game.destroy({ where: { linkId: encounters.map((e) => e.id) } });
    await EventEntry.destroy({ where: { subEventId: subEvents.map((s) => s.id) } });
    await EventCompetition.destroy({ where: { id: eventIds }, force: true, hooks: false });
  }
  await Player.destroy({
    where: { firstName: { [Op.like]: `${TAG}%` } },
    force: true,
    hooks: false,
  });
  await RankingSystem.destroy({ where: { name: { [Op.like]: `${TAG}%` } } });
}

describeOrSkip("the tree of a removed event on Postgres (BAD-506)", () => {
  beforeAll(async () => {
    await sequelize?.authenticate();
    slugifyModels();
    await removeTagged();
  });

  afterEach(() => removeTagged());

  afterAll(async () => {
    await removeTagged();
    await sequelize?.close();
  });

  async function competition() {
    const player = await Player.create({
      firstName: `${TAG}Ann`,
      lastName: "Smash",
      memberId: TAG,
    });
    const system = await RankingSystem.create({ name: `${TAG}system` });
    const event = await EventCompetition.create({
      name: `${TAG}event`,
      season: 2026,
      type: LevelType.PROV,
      official: true,
    });
    const subEvent = await SubEventCompetition.create({
      name: `${TAG}sub`,
      eventType: SubEventTypeEnum.MX,
      eventId: event.id,
    });
    const draw = await DrawCompetition.create({ name: `${TAG}draw`, subeventId: subEvent.id });
    const entry = await EventEntry.create({ subEventId: subEvent.id, drawId: draw.id });
    const encounter = await EncounterCompetition.create({ drawId: draw.id, date: new Date() });
    const game = await Game.create({
      linkId: encounter.id,
      linkType: "competition",
      playedAt: new Date(),
      winner: 1,
    });
    await GamePlayerMembership.create({ gameId: game.id, playerId: player.id, team: 1, player: 1 });
    const point = await RankingPoint.create({
      gameId: game.id,
      playerId: player.id,
      systemId: system.id,
      points: 50,
    });
    return { player, system, event, subEvent, draw, entry, encounter, game, point };
  }

  /** The reads that decide whether a game counts: places and the points list. */
  async function counted(tree: Awaited<ReturnType<typeof competition>>) {
    const games = await tree.player.getGames({
      include: [{ model: RankingPoint, required: true, where: { systemId: tree.system.id } }],
    });
    const points = await RankingPoint.findAll({
      where: { playerId: tree.player.id },
      include: [{ model: Game, attributes: [], required: true }],
    });
    return { games: games.length, points: points.length };
  }

  it("hides the tree and its games stop counting; a restore brings them back", async () => {
    const tree = await competition();
    expect(await counted(tree)).toEqual({ games: 1, points: 1 });

    await sequelize?.transaction((t) =>
      softDelete("EventCompetition", [tree.event.id], undefined, t)
    );

    expect(await SubEventCompetition.findByPk(tree.subEvent.id)).toBeNull();
    expect(await DrawCompetition.findByPk(tree.draw.id)).toBeNull();
    expect(await EventEntry.findByPk(tree.entry.id)).toBeNull();
    expect(await EncounterCompetition.findByPk(tree.encounter.id)).toBeNull();
    expect(await Game.findByPk(tree.game.id)).toBeNull();
    expect(await counted(tree)).toEqual({ games: 0, points: 0 });
    // The points are kept, so a restore needs no recalculation.
    expect(await RankingPoint.findByPk(tree.point.id)).not.toBeNull();

    await sequelize?.transaction((t) => restoreDeleted("EventCompetition", tree.event.id, t));

    expect(await EncounterCompetition.findByPk(tree.encounter.id)).not.toBeNull();
    expect(await EventEntry.findByPk(tree.entry.id)).not.toBeNull();
    expect(await counted(tree)).toEqual({ games: 1, points: 1 });
  });

  it("keeps a sync clean-up a hard delete", async () => {
    const tree = await competition();

    await Game.destroy({ where: { linkId: tree.encounter.id } });
    await EncounterCompetition.destroy({ where: { id: tree.encounter.id } });

    expect(await Game.findByPk(tree.game.id, { paranoid: false })).toBeNull();
    expect(await EncounterCompetition.findByPk(tree.encounter.id, { paranoid: false })).toBeNull();
    expect(await RankingPoint.findByPk(tree.point.id)).toBeNull();
  });
});
