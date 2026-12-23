import { SubEventCompetition, Team } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationTeam } from "../../../models";
import { divisionLimitsExempt, TeamSubeventIndexRule } from "./team-subevent-index.rule";

/**
 * Division limits on enrollment (C320 art. 25, Bijlage 1; BAD-402), with the
 * answers of Badminton Vlaanderen (2026-11-27):
 * - S2-V7: the limits belong to the division. 1e provinciale heren Antwerpen
 *   (32-48) takes a team with index 32 and one with 48.
 * - S2-V8: a team in the overlap zone fits two divisions and the club chooses.
 * - S2-V5: promotion and relegation take priority over the limits, in both
 *   directions; Badman shows a lock instead of an error.
 */
const PROV = { type: "PROV" };
const FIRST_PROV = {
  id: "1e-prov",
  level: 1,
  minBaseIndex: 32,
  maxBaseIndex: 48,
  eventCompetition: PROV,
};
const SECOND_PROV = {
  id: "2e-prov",
  level: 2,
  minBaseIndex: 44,
  maxBaseIndex: 60,
  eventCompetition: PROV,
};
const THIRD_PROV = { id: "3e-prov", level: 3, eventCompetition: PROV };

const TOO_STRONG = "all.v1.entryTeamDrawer.validation.errors.team-to-strong";
const TOO_WEAK = "all.v1.entryTeamDrawer.validation.errors.team-to-week";

/**
 * A team with `baseIndex` enrolling in `subEvent`. With a `standing`, it
 * played last season in `previous`: 2e provinciale for a riser, 1e provinciale
 * for a faller, unless given.
 */
const team = (
  baseIndex: number,
  subEvent: object,
  standing?: { riser?: boolean; faller?: boolean },
  previous: object = standing?.riser ? SECOND_PROV : FIRST_PROV
): EnrollmentValidationTeam => ({
  team: { id: "team-1", teamNumber: 1, type: SubEventTypeEnum.M },
  subEvent: subEvent as unknown as SubEventCompetition,
  baseIndex,
  previousSeasonTeam: standing
    ? ({ entry: { standing, subEventCompetition: previous } } as unknown as Partial<Team>)
    : undefined,
});

const messages = async (t: EnrollmentValidationTeam) => {
  const results = await new TeamSubeventIndexRule().validate({
    teams: [t],
    season: 2026,
  } as unknown as EnrollmentValidationData);
  return results.flatMap((r) => (r.errors ?? []).map((e) => e.message));
};

describe("TeamSubeventIndexRule (BAD-402)", () => {
  it("takes a team on either limit (S2-V7)", async () => {
    expect(await messages(team(32, FIRST_PROV))).toEqual([]);
    expect(await messages(team(48, FIRST_PROV))).toEqual([]);
  });

  it("flags a team stronger than the lower limit or weaker than the upper limit", async () => {
    expect(await messages(team(31, FIRST_PROV))).toEqual([TOO_STRONG]);
    expect(await messages(team(49, FIRST_PROV))).toEqual([TOO_WEAK]);
  });

  it("lets a team in the overlap zone choose either division (S2-V8)", async () => {
    expect(await messages(team(46, FIRST_PROV))).toEqual([]);
    expect(await messages(team(46, SECOND_PROV))).toEqual([]);
  });

  it("does not apply the limits to a promoted or relegated team, in either direction (S2-V5)", async () => {
    expect(await messages(team(30, FIRST_PROV, { riser: true }))).toEqual([]);
    expect(await messages(team(50, FIRST_PROV, { riser: true }))).toEqual([]);
    expect(await messages(team(40, SECOND_PROV, { faller: true }))).toEqual([]);
    expect(await messages(team(62, SECOND_PROV, { faller: true }))).toEqual([]);
  });

  it("marks a promoted or relegated team as exempt from the limits", () => {
    expect(divisionLimitsExempt(team(30, FIRST_PROV, { riser: true }))).toBe(true);
    expect(divisionLimitsExempt(team(40, SECOND_PROV, { faller: true }))).toBe(true);
    expect(divisionLimitsExempt(team(40, SECOND_PROV, {}))).toBe(false);
    expect(divisionLimitsExempt(team(40, SECOND_PROV))).toBe(false);
  });

  it("keeps the limits for a riser that does not go up or a faller that does not go down", async () => {
    // A riser from 2e provinciale that stays there.
    const stays = team(40, SECOND_PROV, { riser: true });
    expect(divisionLimitsExempt(stays)).toBe(false);
    expect(await messages(stays)).toEqual([TOO_STRONG]);
    // A faller from 2e provinciale that enrolls in 1e provinciale.
    const up = team(50, FIRST_PROV, { faller: true }, SECOND_PROV);
    expect(divisionLimitsExempt(up)).toBe(false);
    expect(await messages(up)).toEqual([TOO_WEAK]);
  });

  it("exempts a team relegated from the national competition, whose division has no level (BAD-404)", async () => {
    const national = { id: "national-1", level: null, eventCompetition: { type: "NATIONAL" } };
    const firstLiga = {
      id: "1e-liga",
      level: 1,
      minBaseIndex: 10,
      maxBaseIndex: 30,
      eventCompetition: { type: "LIGA" },
    };
    const relegated = team(40, firstLiga, { faller: true }, national);
    expect(divisionLimitsExempt(relegated)).toBe(true);
    expect(await messages(relegated)).toEqual([]);
  });

  it("checks each limit only when the division has it", async () => {
    expect(await messages(team(20, { ...FIRST_PROV, minBaseIndex: 0 }))).toEqual([]);
    expect(await messages(team(60, { ...FIRST_PROV, minBaseIndex: 0 }))).toEqual([TOO_WEAK]);
    expect(await messages(team(20, { ...FIRST_PROV, maxBaseIndex: null }))).toEqual([TOO_STRONG]);
    expect(await messages(team(99, THIRD_PROV))).toEqual([]);
  });
});
