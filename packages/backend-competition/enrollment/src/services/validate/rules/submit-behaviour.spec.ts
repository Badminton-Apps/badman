import { EntryCompetitionPlayer, Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { EnrollmentValidationData, EnrollmentValidationTeam } from "../../../models";
import { IndexCalculationService } from "../../index-calculation/index-calculation.service";
import { EnrollmentValidationService } from "../enrollment.service";
import { PlayerBaseRule } from "./player-base.rule";
import { PlayerClubRule } from "./player-club.rule";
import { PlayerCompStatusRule } from "./player-comp-status.rule";
import { PlayerGenderRule } from "./player-gender.rule";
import { PlayerMinLevelRule } from "./player-min-level.rule";
import { Rule } from "./_rule.base";
import { TeamBaseGenderRule } from "./team-base-gender.rule";
import { TeamMaxBasePlayersRule } from "./team-max-base-players.rule";

/**
 * The enrollment rules Badminton Vlaanderen decided on (BAD-398, question
 * S1-V4 a–g): per rule whether it passes, fails, and whether a failure blocks
 * the submit or only warns.
 *
 * - a, b, c, f block.
 * - d and e block only once memberships come from Twizzit; until then they warn.
 * - g blocks with a button to request an exception, or warns with the address
 *   to request one. Badman has no request button yet, so it warns.
 */
const ERR = "all.v1.entryTeamDrawer.validation.errors.";

const player = (
  id: string,
  gender: "M" | "F",
  extra: Partial<EntryCompetitionPlayer> & { competitionPlayer?: boolean } = {}
): EntryCompetitionPlayer => {
  const { competitionPlayer = true, ...rest } = extra;
  return {
    id,
    gender,
    player: { id, fullName: `Player ${id}`, competitionPlayer },
    ...rest,
  } as unknown as EntryCompetitionPlayer;
};

const men = (...ids: string[]) => ids.map((id) => player(id, "M"));

const team = (overrides: Partial<EnrollmentValidationTeam> = {}): EnrollmentValidationTeam =>
  ({
    team: { id: "team-2", type: SubEventTypeEnum.M, teamNumber: 2 },
    basePlayers: men("m1", "m2", "m3", "m4"),
    teamPlayers: men("m1", "m2", "m3", "m4"),
    backupPlayers: [],
    subEvent: { id: "sub-2", eventType: SubEventTypeEnum.M, levelWithModifier: 2, maxLevel: 5 },
    system: { amountOfLevels: 12 },
    ...overrides,
  }) as unknown as EnrollmentValidationTeam;

const run = async (rule: Rule, teams: EnrollmentValidationTeam[]) => {
  const results = await rule.validate({
    club: { id: "club-1", name: "Club 1" },
    season: 2026,
    teams,
  } as unknown as EnrollmentValidationData);
  return results.find((r) => r.teamId === "team-2");
};

const errorsOf = async (rule: Rule, teams: EnrollmentValidationTeam[]) =>
  ((await run(rule, teams))?.errors ?? []).map((e) => e.message);

describe("enrollment rules on submit (BAD-398)", () => {
  describe("a. four base players (C320 art. 50§2): blocks", () => {
    const rule = new TeamMaxBasePlayersRule();

    it("blocks", () => expect(rule.onSubmit).toBe("block"));

    it("passes with four base players", async () => {
      expect(await errorsOf(rule, [team()])).toEqual([]);
    });

    it("fails with three base players, also when the competition sets no number", async () => {
      expect(await errorsOf(rule, [team({ basePlayers: men("m1", "m2", "m3") })])).toEqual([
        `${ERR}too-few-base-players`,
      ]);
    });

    it("fails with five base players", async () => {
      expect(
        await errorsOf(rule, [team({ basePlayers: men("m1", "m2", "m3", "m4", "m5") })])
      ).toEqual([`${ERR}too-many-base-players`]);
    });

    it("uses the number of the competition when it sets one", async () => {
      const sixBase = team({
        basePlayers: men("m1", "m2", "m3", "m4", "m5", "m6"),
        subEvent: {
          id: "sub-2",
          eventCompetition: { meta: { amountOfBasePlayers: 6 } },
        } as unknown as EnrollmentValidationTeam["subEvent"],
      });
      expect(await errorsOf(rule, [sixBase])).toEqual([]);
    });
  });

  describe("b. mixed team with two men and two women (C320 art. 50§2): blocks", () => {
    const rule = new TeamBaseGenderRule();
    const mixed = (players: EntryCompetitionPlayer[]) =>
      team({
        team: { id: "team-2", type: SubEventTypeEnum.MX, teamNumber: 2 },
        basePlayers: players,
      });

    it("blocks", () => expect(rule.onSubmit).toBe("block"));

    it("passes with two men and two women", async () => {
      expect(
        await errorsOf(rule, [
          mixed([player("m1", "M"), player("m2", "M"), player("f1", "F"), player("f2", "F")]),
        ])
      ).toEqual([]);
    });

    it("fails with three men and one woman", async () => {
      expect(
        await errorsOf(rule, [
          mixed([player("m1", "M"), player("m2", "M"), player("m3", "M"), player("f1", "F")]),
        ])
      ).toEqual([`${ERR}base-gender-mix`]);
    });
  });

  describe("c. player of the wrong gender in a men's or women's team (C320 art. 50§2): blocks", () => {
    const rule = new PlayerGenderRule();

    it("blocks", () => expect(rule.onSubmit).toBe("block"));

    it("passes with only men in a men's team", async () => {
      expect(await errorsOf(rule, [team()])).toEqual([]);
    });

    it("fails with a woman as base player in a men's team", async () => {
      const withWoman = [player("f1", "F"), ...men("m2", "m3", "m4")];
      expect(await errorsOf(rule, [team({ basePlayers: withWoman, teamPlayers: [] })])).toEqual([
        `${ERR}player-gender`,
      ]);
    });
  });

  describe("d. base player is not a competition player (C320 art. 44): warns", () => {
    const rule = new PlayerCompStatusRule();

    it("warns until the status comes from Twizzit", () => expect(rule.onSubmit).toBe("warn"));

    it("passes with competition players", async () => {
      expect(await errorsOf(rule, [team()])).toEqual([]);
    });

    it("fails for a base player who is not a competition player", async () => {
      const recreant = [player("r1", "M", { competitionPlayer: false }), ...men("m2", "m3", "m4")];
      expect(await errorsOf(rule, [team({ basePlayers: recreant })])).toEqual([
        `${ERR}comp-status-base`,
      ]);
    });
  });

  describe("e. player is not a member of the club (C320 art. 44, C925, C950): warns", () => {
    // Pass and fail cases: player-club.rule.spec.ts.
    it("warns until memberships come from Twizzit", () =>
      expect(new PlayerClubRule().onSubmit).toBe("warn"));
  });

  describe("f. base player in two teams of the same kind (C320 art. 50§3): blocks", () => {
    const rule = new PlayerBaseRule();
    const firstTeam = (basePlayers: EntryCompetitionPlayer[]) =>
      team({
        team: { id: "team-1", type: SubEventTypeEnum.M, teamNumber: 1 },
        basePlayers,
        subEvent: {
          id: "sub-1",
          eventType: SubEventTypeEnum.M,
          levelWithModifier: 1,
        } as unknown as EnrollmentValidationTeam["subEvent"],
      });

    it("blocks", () => expect(rule.onSubmit).toBe("block"));

    it("passes when every base player is in one team only", async () => {
      expect(await errorsOf(rule, [firstTeam(men("a1", "a2", "a3", "a4")), team()])).toEqual([]);
    });

    it("fails on the lower team when a player is a base player of both", async () => {
      expect(await errorsOf(rule, [firstTeam(men("m1", "a2", "a3", "a4")), team()])).toEqual([
        `${ERR}base-other-team`,
      ]);
    });
  });

  describe("g. base player stronger than the division allows, without an exception (C320 art. 25§6, 51§6): warns", () => {
    const rule = new PlayerMinLevelRule();
    // Level 4 is stronger than the division maximum 5.
    const strong = (extra: Partial<EntryCompetitionPlayer> = {}) => [
      player("s1", "M", { single: 4, double: 6, ...extra }),
      ...men("m2", "m3", "m4"),
    ];

    it("warns until Badman has a button to request an exception", () =>
      expect(rule.onSubmit).toBe("warn"));

    it("passes for players within the maximum", async () => {
      expect(await errorsOf(rule, [team()])).toEqual([]);
    });

    it("fails for a stronger base player", async () => {
      expect(await errorsOf(rule, [team({ basePlayers: strong(), teamPlayers: [] })])).toEqual([
        `${ERR}player-min-level`,
      ]);
    });

    it("passes for a stronger base player with a granted exception", async () => {
      expect(
        await errorsOf(rule, [
          team({ basePlayers: strong({ levelException: true }), teamPlayers: [] }),
        ])
      ).toEqual([]);
    });
  });

  describe("validateForSubmit", () => {
    afterEach(() => jest.restoreAllMocks());

    // Every player is a confirmed member of the club.
    const membersOfTheClub = (ids: string[]) =>
      jest.spyOn(Player, "findAll").mockImplementation(
        async () =>
          ids.map((id) => ({
            id,
            fullName: `Player ${id}`,
            getClubs: async () => [
              {
                id: "club-1",
                name: "Club 1",
                ClubPlayerMembership: {
                  clubId: "club-1",
                  membershipType: "NORMAL",
                  isActiveFrom: () => true,
                },
              },
            ],
          })) as unknown as Player[]
      );

    it("reports the warnings of a blocking rule as warnings, for every team", async () => {
      const service = new EnrollmentValidationService({} as IndexCalculationService);
      // m1 is a base player of team 1 and a team player of team 2: PlayerBaseRule
      // (blocks) only warns about that.
      const firstTeam = team({
        team: { id: "team-1", type: SubEventTypeEnum.M, teamNumber: 1 },
        basePlayers: men("m1", "m2", "m3", "m4"),
        teamPlayers: men("m1", "m2", "m3", "m4"),
        subEvent: {
          id: "sub-1",
          eventType: SubEventTypeEnum.M,
          levelWithModifier: 1,
          maxLevel: 5,
        } as unknown as EnrollmentValidationTeam["subEvent"],
      });
      const secondTeam = team({
        basePlayers: men("n1", "n2", "n3", "n4"),
        teamPlayers: men("n1", "n2", "n3", "n4", "m1"),
      });
      jest.spyOn(service, "getValidationData").mockResolvedValue({
        club: { id: "club-1", name: "Club 1" },
        season: 2026,
        teams: [secondTeam, firstTeam],
      } as unknown as EnrollmentValidationData);
      membersOfTheClub(["m1", "m2", "m3", "m4", "n1", "n2", "n3", "n4"]);

      const { teams } = await service.validateForSubmit({ clubId: "club-1", season: 2026 });

      expect(teams.map((t) => t.id).sort()).toEqual(["team-1", "team-2"]);
      const second = teams.find((t) => t.id === "team-2");
      expect(second?.errors).toEqual([]);
      expect(second?.warnings.map((e) => e.message)).toEqual([
        "all.v1.entryTeamDrawer.validation.warnings.base-other-team",
      ]);
      expect(teams.find((t) => t.id === "team-1")?.warnings).toEqual([]);
    });

    it("reports failures of blocking rules as errors and the others as warnings", async () => {
      const service = new EnrollmentValidationService({} as IndexCalculationService);
      // Three base players (a, blocks), one of them not a competition player (d, warns).
      const basePlayers = [player("r1", "M", { competitionPlayer: false }), ...men("m2", "m3")];
      jest.spyOn(service, "getValidationData").mockResolvedValue({
        club: { id: "club-1", name: "Club 1" },
        season: 2026,
        teams: [team({ basePlayers, teamPlayers: basePlayers })],
      } as unknown as EnrollmentValidationData);
      membersOfTheClub(["r1", "m2", "m3"]);

      const { teams } = await service.validateForSubmit({ clubId: "club-1", season: 2026 });

      expect(teams).toHaveLength(1);
      expect(teams[0].errors.map((e) => e.message)).toEqual([`${ERR}too-few-base-players`]);
      expect(teams[0].warnings.map((e) => e.message)).toEqual([
        `${ERR}comp-status-base`,
        `${ERR}comp-status-team`,
      ]);
    });
  });

  // Rules about the team index, the division, risers and fallers and the team
  // order belong to session 2 (BAD-401 to BAD-404); until then they warn.
  it("lets every other rule warn", () => {
    const blocking = EnrollmentValidationService.defaultValidators()
      .filter((r) => r.onSubmit === "block")
      .map((r) => r.constructor.name)
      .sort();
    expect(blocking).toEqual([
      "PlayerBaseRule",
      "PlayerGenderRule",
      "TeamBaseGenderRule",
      "TeamMaxBasePlayersRule",
      "TeamSubEventRule",
    ]);
  });
});
