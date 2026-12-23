import { SubEventCompetition, Team } from "@badman/backend-database";
import { LevelType, SubEventTypeEnum } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationTeam } from "../../../models";
import { TeamRiserFallerRule } from "./team-riser-faller.rule";

/**
 * Promotion and relegation on enrollment (C320 art. 31§2-§3; BAD-403): a
 * riser goes up exactly one division and a faller down exactly one, also
 * between competitions (1e provinciale ↔ the lowest Liga division). Badminton
 * Vlaanderen, 2026-11-27, S2-V12: "ploegen kunnen maximum één afdeling stijgen
 * of dalen". In the lowest division there are no fallers (S2-V11).
 *
 * Example competitions: Liga heren with three divisions, provinciale heren
 * Antwerpen with five.
 */
const LIGA_EVENT = "liga";
const PROV_EVENT = "prov-antwerpen";
const NATIONAL_EVENT = "national";

const division = (eventId: string, type: LevelType | undefined, level: number | null) => ({
  id: `${eventId}-${level}`,
  eventId,
  eventType: SubEventTypeEnum.M,
  level,
  eventCompetition: { id: eventId, type },
});
const liga = (level: number) => division(LIGA_EVENT, LevelType.LIGA, level);
const prov = (level: number) => division(PROV_EVENT, LevelType.PROV, level);
// National competition is mixed only, without levels.
const national = {
  ...division(NATIONAL_EVENT, LevelType.NATIONAL, null),
  eventType: SubEventTypeEnum.MX,
};

const RISER = "all.v1.entryTeamDrawer.validation.errors.riser";
const FALLER = "all.v1.entryTeamDrawer.validation.errors.faller";

const team = (
  previous: object,
  now: object,
  standing: { riser?: boolean; faller?: boolean }
): EnrollmentValidationTeam => ({
  team: { id: "team-1", teamNumber: 1, type: SubEventTypeEnum.M },
  subEvent: now as unknown as SubEventCompetition,
  previousSeasonTeam: {
    entry: { standing, subEventCompetition: previous },
  } as unknown as Partial<Team>,
});

const messages = async (t: EnrollmentValidationTeam) => {
  const results = await new TeamRiserFallerRule().validate({
    teams: [t],
    season: 2026,
  } as unknown as EnrollmentValidationData);
  return results.flatMap((r) => (r.errors ?? []).map((e) => e.message));
};

describe("TeamRiserFallerRule (BAD-403)", () => {
  beforeEach(() => {
    // The levels of every division in the competitions involved.
    jest
      .spyOn(SubEventCompetition, "findAll")
      .mockResolvedValue([
        ...[1, 2, 3].map(liga),
        ...[1, 2, 3, 4, 5].map(prov),
        national,
      ] as unknown as SubEventCompetition[]);
  });

  afterEach(() => jest.restoreAllMocks());

  it("lets a riser go up exactly one division", async () => {
    expect(await messages(team(prov(3), prov(2), { riser: true }))).toEqual([]);
    expect(await messages(team(prov(1), liga(3), { riser: true }))).toEqual([]);
  });

  it("flags a riser that goes up two divisions (S2-V12)", async () => {
    expect(await messages(team(prov(3), prov(1), { riser: true }))).toEqual([RISER]);
    expect(await messages(team(prov(1), liga(2), { riser: true }))).toEqual([RISER]);
  });

  it("flags a riser that stays or goes down", async () => {
    expect(await messages(team(prov(3), prov(3), { riser: true }))).toEqual([RISER]);
    expect(await messages(team(prov(3), prov(4), { riser: true }))).toEqual([RISER]);
  });

  it("lets a faller go down exactly one division", async () => {
    expect(await messages(team(prov(2), prov(3), { faller: true }))).toEqual([]);
    expect(await messages(team(liga(3), prov(1), { faller: true }))).toEqual([]);
  });

  it("flags a faller that goes down two divisions, stays or goes up (S2-V12)", async () => {
    expect(await messages(team(prov(2), prov(4), { faller: true }))).toEqual([FALLER]);
    expect(await messages(team(liga(3), prov(2), { faller: true }))).toEqual([FALLER]);
    expect(await messages(team(prov(2), prov(2), { faller: true }))).toEqual([FALLER]);
    expect(await messages(team(prov(2), prov(1), { faller: true }))).toEqual([FALLER]);
  });

  it("ignores a faller from the lowest division: there is none lower (S2-V11)", async () => {
    expect(await messages(team(prov(5), prov(5), { faller: true }))).toEqual([]);
  });

  it("does not check a move to or from a division without a level (national)", async () => {
    const ligaMixed = { ...liga(1), eventType: SubEventTypeEnum.MX };
    expect(await messages(team(ligaMixed, national, { riser: true }))).toEqual([]);
    expect(await messages(team(national, ligaMixed, { faller: true }))).toEqual([]);
  });

  it("does not check a team that neither rose nor fell, but reports it valid", async () => {
    expect(await messages(team(prov(3), prov(1), {}))).toEqual([]);
    const results = await new TeamRiserFallerRule().validate({
      teams: [team(prov(3), prov(1), {}), { team: { id: "new-team" } } as EnrollmentValidationTeam],
      season: 2026,
    } as unknown as EnrollmentValidationData);
    expect(results).toEqual([
      { teamId: "team-1", errors: [], valid: true },
      { teamId: "new-team", errors: [], valid: true },
    ]);
  });

  it("does not check a team that changed its kind of team", async () => {
    const mixed = { ...prov(3), eventType: SubEventTypeEnum.MX };
    const results = await new TeamRiserFallerRule().validate({
      teams: [team(mixed, prov(3), { riser: true })],
      season: 2026,
    } as unknown as EnrollmentValidationData);
    expect(results).toEqual([{ teamId: "team-1", errors: [], valid: true }]);
  });

  it("does not check a division in an untyped competition", async () => {
    const untyped = division("other", undefined, 2);
    expect(await messages(team(untyped, prov(3), { riser: true }))).toEqual([]);
  });

  it("loads the division levels once for all teams", async () => {
    await new TeamRiserFallerRule().validate({
      teams: [team(prov(3), prov(2), { riser: true }), team(liga(3), prov(1), { faller: true })],
      season: 2026,
    } as unknown as EnrollmentValidationData);
    expect(SubEventCompetition.findAll).toHaveBeenCalledTimes(1);
    expect(SubEventCompetition.findAll).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: [PROV_EVENT, LIGA_EVENT] } })
    );
  });
});
