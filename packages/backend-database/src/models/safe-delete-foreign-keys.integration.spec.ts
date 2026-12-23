import "reflect-metadata";
import { randomUUID } from "crypto";
import { ForeignKeyConstraintError, Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { ChangeEncounterParty, LoggingAction, SubEventTypeEnum } from "@badman/utils";
import { connectIntegrationDb } from "../_testing/integration-db";
import {
  Club,
  Court,
  EncounterChange,
  EncounterChangeDate,
  EncounterCompetition,
  Game,
  Location,
  Logging,
  Player,
  Team,
} from ".";

/**
 * BAD-472 against a real Postgres: deleting a player, location or court keeps the history that
 * only refers to it, and a club with teams or a team with encounters cannot be deleted.
 *
 * The keys come from the migration `20261222100000-safe_delete_foreign_keys`, so run the
 * migrations on the dev database first. Opt-in (RUN_INTEGRATION_TESTS=1) and local only. Every
 * row is tagged `bad472-` (teams use the sentinel season 9999); leftovers of a crashed run are
 * removed at the start.
 */
const TAG = "bad472-";
const SEASON = 9999;

const sequelize: Sequelize | null = connectIntegrationDb("Safe delete integration tests");
const describeOrSkip = sequelize ? describe : describe.skip;

type Fixture = {
  club: Club;
  player: Player;
  location: Location;
  court: Court;
  home: Team;
  away: Team;
  encounter: EncounterCompetition;
  changeDate: EncounterChangeDate;
  game: Game;
  log: Logging;
};

async function removeTagged() {
  const clubs = await Club.findAll({ where: { name: { [Op.like]: `${TAG}%` } } });
  const clubIds = clubs.map((c) => c.id);
  const players = await Player.findAll({ where: { firstName: { [Op.like]: `${TAG}%` } } });
  const playerIds = players.map((p) => p.id);
  const teams = await Team.findAll({
    where: { [Op.or]: [{ clubId: clubIds }, { season: SEASON, name: { [Op.like]: `${TAG}%` } }] },
  });
  const teamIds = teams.map((t) => t.id);
  const encounters = await EncounterCompetition.findAll({
    where: { [Op.or]: [{ homeTeamId: teamIds }, { awayTeamId: teamIds }] },
    // Hidden ones too (BAD-506): a hidden encounter still holds the team's foreign key.
    paranoid: false,
  });
  const encounterIds = encounters.map((e) => e.id);
  const changes = await EncounterChange.findAll({ where: { encounterId: encounterIds } });

  await Logging.destroy({ where: { meta: { tag: TAG } } as never, hooks: false });
  await Game.destroy({ where: { linkId: encounterIds }, hooks: false, force: true });
  await EncounterChangeDate.destroy({
    where: { encounterChangeId: changes.map((c) => c.id) },
    hooks: false,
  });
  await EncounterChange.destroy({
    where: { id: changes.map((c) => c.id) },
    hooks: false,
  });
  await EncounterCompetition.destroy({ where: { id: encounterIds }, hooks: false, force: true });
  await Team.destroy({ where: { id: teamIds }, hooks: false, force: true });
  const locations = await Location.findAll({ where: { clubId: clubIds } });
  await Court.destroy({
    where: { locationId: locations.map((l) => l.id) },
    hooks: false,
  });
  await Location.destroy({ where: { id: locations.map((l) => l.id) }, hooks: false, force: true });
  await Player.destroy({ where: { id: playerIds }, hooks: false, force: true });
  await Club.destroy({ where: { id: clubIds }, hooks: false, force: true });
}

async function createFixture(): Promise<Fixture> {
  const opts = { hooks: false } as const;
  const club = await Club.create({ name: `${TAG}club` } as never, opts);
  const player = await Player.create(
    { firstName: `${TAG}player`, lastName: "Test" } as never,
    opts
  );
  const location = await Location.create({ name: `${TAG}hall`, clubId: club.id } as never, opts);
  const court = await Court.create({ name: `${TAG}court`, locationId: location.id } as never, opts);
  const team = (name: string, teamNumber: number) =>
    Team.create(
      {
        name: `${TAG}${name}`,
        clubId: club.id,
        season: SEASON,
        link: randomUUID(),
        teamNumber,
        type: SubEventTypeEnum.MX,
        captainId: player.id,
        prefferedLocationId: location.id,
        prefferedLocation2Id: location.id,
      } as never,
      opts
    );
  const home = await team("home", 1);
  const away = await team("away", 2);
  const encounter = await EncounterCompetition.create(
    {
      homeTeamId: home.id,
      awayTeamId: away.id,
      enteredById: player.id,
      acceptedById: player.id,
      gameLeaderId: player.id,
      locationId: location.id,
      originalLocationId: location.id,
    } as never,
    opts
  );
  const change = await EncounterChange.create(
    {
      encounterId: encounter.id,
      lastActionBy: ChangeEncounterParty.HOME,
      lastActionAt: new Date(),
    } as never,
    opts
  );
  const changeDate = await EncounterChangeDate.create(
    {
      encounterChangeId: change.id,
      date: new Date(),
      locationId: location.id,
    } as never,
    opts
  );
  const game = await Game.create(
    { linkId: encounter.id, linkType: "competition", courtId: court.id } as never,
    opts
  );
  const log = await Logging.create(
    { action: LoggingAction.EncounterChanged, playerId: player.id, meta: { tag: TAG } } as never,
    opts
  );
  return { club, player, location, court, home, away, encounter, changeDate, game, log };
}

describeOrSkip("deleting records keeps their history (BAD-472)", () => {
  let f: Fixture;

  beforeAll(async () => {
    await removeTagged();
  });

  beforeEach(async () => {
    f = await createFixture();
  });

  afterEach(async () => {
    await removeTagged();
  });

  afterAll(async () => {
    await sequelize?.close();
  });

  it("deleting a player keeps the encounters, teams and audit entries that refer to them", async () => {
    await Player.destroy({ where: { id: f.player.id }, hooks: false, force: true });

    const encounter = await EncounterCompetition.findByPk(f.encounter.id);
    expect(encounter).not.toBeNull();
    expect(encounter?.getDataValue("enteredById" as never)).toBeNull();
    expect(encounter?.getDataValue("acceptedById" as never)).toBeNull();
    expect(encounter?.gameLeaderId).toBeNull();

    const home = await Team.findByPk(f.home.id);
    expect(home).not.toBeNull();
    expect(home?.captainId).toBeNull();

    const log = await Logging.findByPk(f.log.id);
    expect(log).not.toBeNull();
    expect(log?.playerId).toBeNull();
  });

  it("deleting a court keeps its games", async () => {
    await Court.destroy({ where: { id: f.court.id }, hooks: false });

    const game = await Game.findByPk(f.game.id);
    expect(game).not.toBeNull();
    expect(game?.courtId).toBeNull();
  });

  it("deleting a location keeps the teams, encounters and proposed dates that refer to it", async () => {
    await Location.destroy({ where: { id: f.location.id }, hooks: false, force: true });

    const home = await Team.findByPk(f.home.id);
    expect(home).not.toBeNull();
    expect(home?.prefferedLocationId).toBeNull();
    expect(home?.prefferedLocation2Id).toBeNull();

    const encounter = await EncounterCompetition.findByPk(f.encounter.id);
    expect(encounter).not.toBeNull();
    expect(encounter?.locationId).toBeNull();
    expect(encounter?.originalLocationId).toBeNull();

    const changeDate = await EncounterChangeDate.findByPk(f.changeDate.id);
    expect(changeDate).not.toBeNull();
    expect(changeDate?.locationId).toBeNull();

    // The hall's courts go with it; the games on them stay.
    expect(await Game.findByPk(f.game.id)).not.toBeNull();
  });

  // A hard delete (a script or purge; the API only soft deletes since BAD-475) is refused by
  // these keys; pin the constraint name and the "update or delete" message here.
  const refusalOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
    } catch (err) {
      return err as ForeignKeyConstraintError;
    }
    throw new Error("expected the delete to be refused");
  };

  it("the hard-delete key refuses a team with encounters", async () => {
    const err = await refusalOf(
      Team.destroy({ where: { id: f.home.id }, hooks: false, force: true })
    );
    expect(err).toBeInstanceOf(ForeignKeyConstraintError);
    expect(err.index).toBe("EncounterCompetitions_homeTeamId_fkey");
    expect(err.parent?.message).toMatch(/^update or delete on table "Teams"/);
    expect(await EncounterCompetition.findByPk(f.encounter.id)).not.toBeNull();
  });

  it("the hard-delete key refuses a club with teams", async () => {
    const err = await refusalOf(
      Club.destroy({ where: { id: f.club.id }, hooks: false, force: true })
    );
    expect(err).toBeInstanceOf(ForeignKeyConstraintError);
    expect(err.index).toBe("Teams_clubId_fkey");
    expect(err.parent?.message).toMatch(/^update or delete on table "Clubs"/);
    expect(await Team.findByPk(f.home.id)).not.toBeNull();
  });
});
