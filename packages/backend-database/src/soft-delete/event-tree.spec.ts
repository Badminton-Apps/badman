import "reflect-metadata";
import { GameType, LevelType, SubEventTypeEnum } from "@badman/utils";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { slugifyModels } from "../database.module";
import * as sequelizeModels from "../models";
import {
  DrawCompetition,
  DrawTournament,
  EncounterCompetition,
  EventCompetition,
  EventEntry,
  EventTournament,
  Game,
  GamePlayerMembership,
  Player,
  RankingPoint,
  RankingSystem,
  SubEventCompetition,
  SubEventTournament,
} from "../models";
import { restoreDeleted, restoreForSync, softDelete } from "./soft-delete";

const TREE_MODELS = [
  SubEventCompetition,
  SubEventTournament,
  DrawCompetition,
  DrawTournament,
  EncounterCompetition,
  Game,
  EventEntry,
];

describe("the tree of a removed event (BAD-506)", () => {
  let sequelize: Sequelize;
  let player: Player;
  let system: RankingSystem;

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
    slugifyModels();
    player = await Player.create({ firstName: "Ann", lastName: "Smash", memberId: "506" });
    system = await RankingSystem.create({ name: "BV 506" });
  });

  afterAll(() => sequelize.close());

  afterEach(async () => {
    for (const model of [
      RankingPoint,
      GamePlayerMembership,
      ...TREE_MODELS,
      EventCompetition,
      EventTournament,
    ]) {
      await (model as unknown as typeof Game).destroy({ where: {}, force: true });
    }
  });

  /** A competition with one sub-event, draw, entry, encounter and game with points. */
  async function competition(name: string) {
    const event = await EventCompetition.create({
      name,
      season: 2026,
      type: LevelType.PROV,
      official: true,
    });
    const subEvent = await SubEventCompetition.create({
      name,
      eventType: SubEventTypeEnum.MX,
      eventId: event.id,
    });
    const draw = await DrawCompetition.create({ name, subeventId: subEvent.id });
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
    return { event, subEvent, draw, entry, encounter, game, point };
  }

  async function tournament(name: string) {
    const event = await EventTournament.create({ name, season: 2026 });
    const subEvent = await SubEventTournament.create({
      name,
      eventType: SubEventTypeEnum.MX,
      gameType: GameType.D,
      eventId: event.id,
    });
    const draw = await DrawTournament.create({ name, subeventId: subEvent.id });
    // The SQLite schema keeps the competition foreign keys on entries; Postgres has none.
    await sequelize.query("PRAGMA foreign_keys = OFF");
    const entry = await EventEntry.create({ subEventId: subEvent.id, drawId: draw.id });
    await sequelize.query("PRAGMA foreign_keys = ON");
    const game = await Game.create({
      linkId: draw.id,
      linkType: "tournament",
      playedAt: new Date(),
    });
    return { event, subEvent, draw, entry, game };
  }

  const visible = async (model: unknown, id: string) =>
    (await (model as typeof Game).findByPk(id)) !== null;

  it.each(TREE_MODELS)("%p is paranoid", (model) => {
    expect(model.options.paranoid).toBe(true);
  });

  describe("destroy() stays a hard delete", () => {
    it("for an instance", async () => {
      const { game } = await competition("Hard instance");

      await game.destroy();

      expect(await Game.findByPk(game.id, { paranoid: false })).toBeNull();
    });

    it("for a bulk destroy, as the sync cleans up", async () => {
      const { encounter, draw } = await competition("Hard bulk");

      await Game.destroy({ where: { linkId: encounter.id } });
      await EncounterCompetition.destroy({ where: { drawId: draw.id } });

      expect(await Game.count({ paranoid: false })).toBe(0);
      expect(await EncounterCompetition.count({ paranoid: false })).toBe(0);
    });
  });

  describe("removing a competition", () => {
    it("hides its sub-events, draws, entries, encounters and games", async () => {
      const tree = await competition("Removed");

      await sequelize.transaction((t) => softDelete("EventCompetition", [tree.event.id], "a", t));

      expect(await visible(SubEventCompetition, tree.subEvent.id)).toBe(false);
      expect(await visible(DrawCompetition, tree.draw.id)).toBe(false);
      expect(await visible(EventEntry, tree.entry.id)).toBe(false);
      expect(await visible(EncounterCompetition, tree.encounter.id)).toBe(false);
      expect(await visible(Game, tree.game.id)).toBe(false);
      const event = await EventCompetition.findByPk(tree.event.id, { paranoid: false });
      const game = await Game.findByPk(tree.game.id, { paranoid: false });
      expect(game?.deletedAt).toEqual(event?.deletedAt);
    });

    it("stops its games counting for the ranking, and keeps their points", async () => {
      const tree = await competition("Ranking");

      await sequelize.transaction((t) => softDelete("EventCompetition", [tree.event.id], "a", t));

      // The places calculation reads a player's games this way.
      expect(await player.getGames()).toHaveLength(0);
      expect(await RankingPoint.findByPk(tree.point.id)).not.toBeNull();
    });

    it("leaves other competitions alone", async () => {
      const removed = await competition("Removed");
      const other = await competition("Other");

      await sequelize.transaction((t) =>
        softDelete("EventCompetition", [removed.event.id], "a", t)
      );

      expect(await visible(Game, other.game.id)).toBe(true);
      expect(await visible(EncounterCompetition, other.encounter.id)).toBe(true);
      expect(await visible(SubEventCompetition, other.subEvent.id)).toBe(true);
    });
  });

  describe("restoring a competition", () => {
    it("shows its tree again, and its games count again", async () => {
      const tree = await competition("Restored");
      await sequelize.transaction((t) => softDelete("EventCompetition", [tree.event.id], "a", t));

      await sequelize.transaction((t) => restoreDeleted("EventCompetition", tree.event.id, t));

      expect(await visible(SubEventCompetition, tree.subEvent.id)).toBe(true);
      expect(await visible(DrawCompetition, tree.draw.id)).toBe(true);
      expect(await visible(EventEntry, tree.entry.id)).toBe(true);
      expect(await visible(EncounterCompetition, tree.encounter.id)).toBe(true);
      expect(await visible(Game, tree.game.id)).toBe(true);
      expect(await player.getGames()).toHaveLength(1);
    });

    it("also when the sync finds the competition again", async () => {
      const tree = await competition("Synced");
      await sequelize.transaction((t) => softDelete("EventCompetition", [tree.event.id], "a", t));
      const deleted = await EventCompetition.findByPk(tree.event.id, { paranoid: false });

      await restoreForSync("EventCompetition", [deleted]);

      expect(await visible(Game, tree.game.id)).toBe(true);
      expect(await visible(EncounterCompetition, tree.encounter.id)).toBe(true);
    });

    it("leaves a row hidden at another moment hidden", async () => {
      const tree = await competition("Other moment");
      await sequelize.transaction((t) => softDelete("EventCompetition", [tree.event.id], "a", t));
      const earlier = new Date("2026-01-01T00:00:00Z");
      await Game.update(
        { deletedAt: earlier } as never,
        { where: { id: tree.game.id }, paranoid: false, hooks: false } as never
      );

      await sequelize.transaction((t) => restoreDeleted("EventCompetition", tree.event.id, t));

      expect(await visible(EncounterCompetition, tree.encounter.id)).toBe(true);
      expect(await visible(Game, tree.game.id)).toBe(false);
    });
  });

  describe("a tournament", () => {
    it("hides its tree when removed and shows it again when restored", async () => {
      const tree = await tournament("Tournament");

      await sequelize.transaction((t) => softDelete("EventTournament", [tree.event.id], "a", t));

      expect(await visible(SubEventTournament, tree.subEvent.id)).toBe(false);
      expect(await visible(DrawTournament, tree.draw.id)).toBe(false);
      expect(await visible(EventEntry, tree.entry.id)).toBe(false);
      expect(await visible(Game, tree.game.id)).toBe(false);

      await sequelize.transaction((t) => restoreDeleted("EventTournament", tree.event.id, t));

      expect(await visible(SubEventTournament, tree.subEvent.id)).toBe(true);
      expect(await visible(DrawTournament, tree.draw.id)).toBe(true);
      expect(await visible(EventEntry, tree.entry.id)).toBe(true);
      expect(await visible(Game, tree.game.id)).toBe(true);
    });
  });

  it("removing another type touches no event tree", async () => {
    const tree = await competition("Untouched");

    await sequelize.transaction((t) => softDelete("Player", [player.id], "a", t));
    await sequelize.transaction((t) => restoreDeleted("Player", player.id, t));

    expect(await visible(Game, tree.game.id)).toBe(true);
  });
});
