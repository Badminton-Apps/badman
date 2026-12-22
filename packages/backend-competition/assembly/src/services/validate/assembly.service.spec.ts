import {
  Assembly,
  Club,
  ClubBuilder,
  ClubPlayerMembership,
  DatabaseModule,
  DrawCompetition,
  DrawCompetitionBuilder,
  EncounterCompetition,
  EncounterCompetitionBuilder,
  EventCompetition,
  EventCompetitionBuilder,
  EventCompetitionEntryBuilder,
  Player,
  PlayerBuilder,
  RankingPlaceBuilder,
  RankingSystem,
  Rule,
  SubEventCompetition,
  SubEventCompetitionBuilder,
  SystemBuilder,
  SystemGroupBuilder,
  Team,
  TeamBuilder,
} from "@badman/backend-database";
import { NotFoundException } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { Test, TestingModule } from "@nestjs/testing";
import { Op } from "sequelize";
import { Sequelize } from "sequelize-typescript";

import { LevelType, RankingSystems, SubEventTypeEnum, TeamMembershipType } from "@badman/utils";
import { AssemblyValidationError } from "../../models";
import { AssemblyValidationService } from "./assembly.service";
import {
  PlayerClubRule,
  PlayerCompStatusRule,
  PlayerCompStatusRuleParams,
  PlayerGenderRule,
  PlayerGenderRuleIndividualParams,
  PlayerGenderRulePartnerParams,
  PlayerMaxGamesRule,
  PlayerMaxGamesRuleParams,
  PlayerMinLevelRule,
  PlayerMinLevelRuleParams,
  PlayerOrderRule,
  PlayerOrderRuleDoubleParams,
  PlayerOrderRuleSingleParams,
  PlayerOtherLineUpRule,
  SamePairsRule,
  TeamBaseIndexRule,
  TeamBaseIndexRuleParams,
  TeamClubBaseRule,
  TeamClubBaseRuleParams,
  TeamSubeventIndexRule,
  TeamSubeventIndexRuleParams,
} from "./rules";

describe("AssemblyValidationService", () => {
  let service: AssemblyValidationService;
  let system: RankingSystem;
  let draw: DrawCompetition;
  let event: EventCompetition;
  let subEvent: SubEventCompetition;
  let encounter: EncounterCompetition;
  let module: TestingModule;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      providers: [AssemblyValidationService],
      imports: [
        ConfigModule.forRoot({
          envFilePath: ".env.test",
        }),
        DatabaseModule,
      ],
    }).compile();

    // Setup db
    const sequelize = module.get<Sequelize>(Sequelize);
    await sequelize.sync({ force: true });

    service = module.get<AssemblyValidationService>(AssemblyValidationService);
    await service.onApplicationBootstrap();

    const group = SystemGroupBuilder.Create();
    system = await SystemBuilder.Create(RankingSystems.BVL, 12, 75, 50)
      .AsPrimary()
      .WithGroup(group)
      .Build();

    const drawBuilder = DrawCompetitionBuilder.Create().WithName("Test draw");

    const subEventBuilder = SubEventCompetitionBuilder.Create(SubEventTypeEnum.MX, "Test SubEvent")
      .WithIndex(53, 70)
      .WitnMaxLevel(6);

    const encounterBuilder = EncounterCompetitionBuilder.Create();

    event = await EventCompetitionBuilder.Create(LevelType.PROV)
      .WithYear(2020)
      .WithName("Test Event")
      .WithSubEvent(subEventBuilder.WithDraw(drawBuilder.WithEnouncter(encounterBuilder)))
      .Build();

    draw = await drawBuilder.Build();
    subEvent = await subEventBuilder.Build();
    encounter = await encounterBuilder.Build();
  }, 50000);

  it("should be defined", () => {
    expect(service).toBeDefined();
  });

  it("refuses an unknown team as not found (BAD-477)", async () => {
    await expect(
      service.fetchData({
        teamId: "00000000-0000-4000-8000-000000000000",
        encounterId: encounter.id,
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("refuses an unknown ranking system as not found (BAD-477)", async () => {
    const club = await Club.create({ name: "Club" });
    const team = await Team.create({
      name: "Club 1G",
      season: 2020,
      clubId: club.id,
      type: SubEventTypeEnum.MX,
      teamNumber: 1,
    });

    await expect(
      service.fetchData({
        teamId: team.id,
        encounterId: encounter.id,
        systemId: "00000000-0000-4000-8000-000000000000",
      })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("refuses a team without an entry as not found when no encounter is given (BAD-477)", async () => {
    const club = await Club.create({ name: "Club" });
    const team = await Team.create({
      name: "Club 1G",
      season: 2020,
      clubId: club.id,
      type: SubEventTypeEnum.MX,
      teamNumber: 1,
    });

    await expect(service.fetchData({ teamId: team.id })).rejects.toBeInstanceOf(NotFoundException);
  });

  describe("faults in our own data stay internal errors (BAD-477)", () => {
    it("a stored team without a type", async () => {
      const club = await Club.create({ name: "Club" });
      const team = await Team.create({
        name: "Club 1G",
        season: 2020,
        clubId: club.id,
        teamNumber: 1,
      });

      const result = service.fetchData({ teamId: team.id, encounterId: encounter.id });

      await expect(result).rejects.toThrow("is missing its season, club or type");
      await expect(result).rejects.not.toBeInstanceOf(NotFoundException);
    });

    it("an encounter whose draw has no sub-event", async () => {
      const club = await Club.create({ name: "Club" });
      const team = await Team.create({
        name: "Club 1G",
        season: 2020,
        clubId: club.id,
        type: SubEventTypeEnum.MX,
        teamNumber: 1,
      });
      const orphanDraw = await DrawCompetition.create({ name: "Orphan draw" });
      const orphanEncounter = await EncounterCompetition.create({ drawId: orphanDraw.id });

      const result = service.fetchData({ teamId: team.id, encounterId: orphanEncounter.id });

      await expect(result).rejects.toThrow(
        `SubEvent not found for encounter ${orphanEncounter.id}`
      );
      await expect(result).rejects.not.toBeInstanceOf(NotFoundException);
    });
  });

  describe("Doubles Male team checks", () => {
    let player666: Player;
    let player555: Player;
    let player777: Player;
    let player888: Player;
    let player999: Player;

    let player111: Player;

    let team: Team;

    beforeEach(async () => {
      player111 = await PlayerBuilder.Create()
        .WithName("player 1 - 1 - 1", "team 1")
        .WithCompetitionStatus(false)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(1, 1, 1)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        )
        .Build();

      const player555B = PlayerBuilder.Create()
        .WithName("player 5 - 5 - 5", "team 1")
        .WithCompetitionStatus(false)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(5, 5, 5)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player666B = PlayerBuilder.Create()
        .WithName("player 6 - 6 - 6", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("M")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(6, 6, 6)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player777B = PlayerBuilder.Create()
        .WithName("player 7 - 7 - 7", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("M")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(7, 7, 7)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player888B = PlayerBuilder.Create()
        .WithName("player 8 - 8 - 8", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("M")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(8, 8, 8)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player999B = PlayerBuilder.Create()
        .WithName("player 9 - 9 - 9", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("M")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(9, 9, 9)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const teamB = TeamBuilder.Create(SubEventTypeEnum.M)
        .WithTeamNumber(1)
        .WithSeason(event.season)
        .WithName("team 1");

      await ClubBuilder.Create()
        .WithName("club 1")
        .WithTeam(
          teamB
            .WithPlayer(player777B, TeamMembershipType.REGULAR)
            .WithPlayer(player888B, TeamMembershipType.REGULAR)
            .WithPlayer(player999B, TeamMembershipType.REGULAR)
            .WithPlayer(player666B, TeamMembershipType.REGULAR)
            .WithEntry(
              EventCompetitionEntryBuilder.Create("competition")
                .WithDrawId(draw.id)
                .WithSubEventId(subEvent.id)
                .WithBasePlayer(player666B, 6, 6, 6)
                .WithBasePlayer(player777B, 7, 7, 7)
                .WithBasePlayer(player888B, 8, 8, 8)
                .WithBasePlayer(player999B, 9, 9, 9)
                .WithBaseIndex(60)
            )
        )
        .Build();

      player555 = await player555B.Build();
      player666 = await player666B.Build();
      player777 = await player777B.Build();
      player888 = await player888B.Build();
      player999 = await player999B.Build();

      team = await teamB.Build();
    });

    it("should be a valid assembly", async () => {
      const validation = await service.validate({
        systemId: system.id,
        teamId: team?.id,
        encounterId: encounter.id,
        single1: player666.id,
        single2: player777.id,
        single3: player888.id,
        single4: player999.id,
        double1: [player666.id, player777.id],
        double2: [player666.id, player888.id],
        double3: [player777.id, player999.id],
        double4: [player888.id, player999.id],
      });

      expect(validation).toBeDefined();
      expect(validation.valid).toBeTruthy();
    });

    describe("Rule [PlayerClubRule] (BAD-460)", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerClubRule, {
          activated: true,
        });
      });

      it("warns for players who are no member of the club on the day of the encounter", async () => {
        await encounter.update({ date: new Date("2020-11-14T17:00:00.000+01:00") });
        const otherClub = await ClubBuilder.Create().WithName("club 2").Build();
        const since2020 = new Date("2020-07-01T00:00:00.000+02:00");
        await ClubPlayerMembership.create({
          playerId: player666.id,
          clubId: team.clubId,
          start: since2020,
          confirmed: true,
        } as ClubPlayerMembership);
        await ClubPlayerMembership.create({
          playerId: player555.id,
          clubId: otherClub.id,
          start: since2020,
          confirmed: true,
        } as ClubPlayerMembership);

        const validation = await service.validate({
          systemId: system.id,
          teamId: team?.id,
          encounterId: encounter.id,
          single1: player666.id,
          single2: player777.id,
          subtitudes: [player555.id],
        });

        expect(validation.valid).toBe(true);
        expect(validation.warnings).toEqual(
          expect.arrayContaining([
            {
              message: "all.competition.team-assembly.warnings.player-club-none",
              params: { player: { id: player777.id, fullName: player777.fullName } },
            },
            expect.objectContaining({
              message: "all.competition.team-assembly.warnings.player-club",
              params: expect.objectContaining({
                player: { id: player555.id, fullName: player555.fullName },
                activeClub: { id: otherClub.id, name: "club 2" },
              }),
            }),
          ])
        );
        expect(validation.warnings).toHaveLength(2);
      });
    });

    describe("Rule [SamePairsRule] (BAD-461)", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(SamePairsRule, {
          activated: true,
        });
      });

      const repeatedPair = () => ({
        double1: [player555.id, player999.id],
        double2: [player999.id, player555.id],
      });

      const opponentTeam = async () => {
        const opponentB = TeamBuilder.Create(SubEventTypeEnum.M)
          .WithTeamNumber(1)
          .WithSeason(event.season)
          .WithName("opponent 1");
        await ClubBuilder.Create().WithName("opponent club").WithTeam(opponentB).Build();
        return opponentB.Build();
      };

      const validateRepeatedPair = (
        options: { readOtherLineUps?: boolean; readOpponentLineUp?: boolean } = {
          readOtherLineUps: true,
          readOpponentLineUp: true,
        }
      ) =>
        service.validate(
          {
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player777.id, player666.id],
          },
          undefined,
          options
        );

      it.each([
        ["home", true],
        ["away", false],
      ])(
        "warns when both teams field the same pair in the same two doubles (as %s team)",
        async (_side, home) => {
          const opponent = await opponentTeam();
          await encounter.update(
            home
              ? { homeTeamId: team.id, awayTeamId: opponent.id }
              : { homeTeamId: opponent.id, awayTeamId: team.id }
          );
          await Assembly.create({
            encounterId: encounter.id,
            teamId: opponent.id,
            assembly: repeatedPair(),
          } as Assembly);

          const validation = await validateRepeatedPair();

          expect(validation.valid).toBe(true);
          expect(validation.warnings).toEqual([
            {
              message: "all.competition.team-assembly.warnings.same-pairs",
              params: { game1: "double1", game2: "double2" },
            },
          ]);
        }
      );

      it("does not read the opponent's line-up unless asked to (BAD-454)", async () => {
        const opponent = await opponentTeam();
        await encounter.update({ homeTeamId: team.id, awayTeamId: opponent.id });
        await Assembly.create({
          encounterId: encounter.id,
          teamId: opponent.id,
          assembly: repeatedPair(),
        } as Assembly);

        const validation = await validateRepeatedPair({ readOpponentLineUp: false });

        expect(validation.warnings).toEqual([]);
      });

      // The own side may read the club's other line-ups, but the opponent's stays hidden until
      // the caller may see it (BAD-485): the warning would tell which pairs it holds (BAD-470).
      it("does not read the opponent's line-up while the caller may not see it (BAD-470)", async () => {
        const opponent = await opponentTeam();
        await encounter.update({ homeTeamId: team.id, awayTeamId: opponent.id });
        await Assembly.create({
          encounterId: encounter.id,
          teamId: opponent.id,
          assembly: repeatedPair(),
        } as Assembly);

        const validation = await validateRepeatedPair({
          readOtherLineUps: true,
          readOpponentLineUp: false,
        });

        expect(validation.warnings).toEqual([]);
      });

      it("does not compare with the team's own saved line-up", async () => {
        const opponent = await opponentTeam();
        await encounter.update({ homeTeamId: team.id, awayTeamId: opponent.id });
        await Assembly.create({
          encounterId: encounter.id,
          teamId: team.id,
          assembly: repeatedPair(),
        } as Assembly);

        const validation = await validateRepeatedPair();

        expect(validation.warnings).toEqual([]);
      });
    });

    describe("Rule [PlayerOtherLineUpRule] (BAD-454)", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerOtherLineUpRule, {
          activated: true,
        });
        // This encounter of team 1 starts on Saturday 12 December 2020 at 14:00.
        await encounter.update({
          date: new Date("2020-12-12T14:00:00.000+01:00"),
          homeTeamId: team.id,
        });
      });

      /** A saved line-up of `lineUpTeam` for an encounter at `date`. */
      const otherLineUp = async (lineUpTeam: Team, date: string, playerIds: string[]) => {
        const other = await EncounterCompetition.create({
          date: new Date(date),
          homeTeamId: lineUpTeam.id,
        } as EncounterCompetition);
        await Assembly.create({
          encounterId: other.id,
          teamId: lineUpTeam.id,
          assembly: { single1: playerIds[0], subtitudes: playerIds.slice(1) },
        } as Assembly);
        return other;
      };

      const secondTeam = async (clubId?: string) => {
        const second = await Team.create({
          name: "team 2",
          type: SubEventTypeEnum.MX,
          teamNumber: 2,
          season: event.season,
          clubId,
        } as Team);
        return second;
      };

      const validateLineUp = (readOtherLineUps = true) =>
        service.validate(
          {
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
          },
          undefined,
          { readOtherLineUps }
        );

      it("reports a player on the line-up of another team of the club 2h later", async () => {
        const team2 = await secondTeam(team.clubId);
        const other = await otherLineUp(team2, "2020-12-12T16:00:00.000+01:00", [player666.id]);

        const validation = await validateLineUp();

        expect(validation.valid).toBe(false);
        expect(validation.errors).toEqual([
          {
            message: "all.competition.team-assembly.errors.player-other-line-up",
            params: expect.objectContaining({
              player: { id: player666.id, fullName: player666.fullName },
              team: { id: team2.id, name: team2.name },
              encounter: expect.objectContaining({ id: other.id, time: "16:00" }),
            }),
          },
        ]);
      });

      it("reads no other line-ups unless asked to", async () => {
        const team2 = await secondTeam(team.clubId);
        await otherLineUp(team2, "2020-12-12T16:00:00.000+01:00", [player666.id]);

        const validation = await validateLineUp(false);

        expect(validation.errors).toEqual([]);
        expect(validation.warnings).toEqual([]);
      });

      it("reports a player on the club's other team in this same encounter", async () => {
        const team2 = await secondTeam(team.clubId);
        await encounter.update({ awayTeamId: team2.id });
        await Assembly.create({
          encounterId: encounter.id,
          teamId: team2.id,
          assembly: { single1: player666.id },
        } as Assembly);

        const validation = await validateLineUp();

        expect(validation.errors).toEqual([
          expect.objectContaining({
            message: "all.competition.team-assembly.errors.player-other-line-up",
            params: expect.objectContaining({
              player: expect.objectContaining({ id: player666.id }),
              team: { id: team2.id, name: team2.name },
              encounter: expect.objectContaining({ id: encounter.id, time: "14:00" }),
            }),
          }),
        ]);
      });

      it("uses only the newest saved line-up of a team for an encounter", async () => {
        const team2 = await secondTeam(team.clubId);
        const other = await otherLineUp(team2, "2020-12-12T16:00:00.000+01:00", [player666.id]);
        const newer = await Assembly.create({
          encounterId: other.id,
          teamId: team2.id,
          assembly: { single1: player999.id },
        } as Assembly);
        // Sequelize sets updatedAt itself on every update, so the dates are written directly.
        const setUpdatedAt = (where: object, updatedAt: string) =>
          Assembly.sequelize!.getQueryInterface().bulkUpdate(
            Assembly.getTableName(),
            { updatedAt: updatedAt },
            where
          );
        await setUpdatedAt(
          { id: { [Op.ne]: newer.id }, teamId: team2.id },
          "2020-12-01 00:00:00.000 +00:00"
        );
        await setUpdatedAt({ id: newer.id }, "2020-12-10 00:00:00.000 +00:00");
        const validation = await validateLineUp();

        expect(validation.errors).toEqual([]);
        expect(validation.warnings).toEqual([]);
      });

      it("warns for a substitute on a line-up 3h later", async () => {
        const team2 = await secondTeam(team.clubId);
        await otherLineUp(team2, "2020-12-12T17:00:00.000+01:00", [player999.id, player777.id]);

        const validation = await validateLineUp();

        expect(validation.valid).toBe(true);
        expect(validation.warnings).toEqual([
          expect.objectContaining({
            message: "all.competition.team-assembly.warnings.player-other-line-up",
            params: expect.objectContaining({
              player: expect.objectContaining({ id: player777.id }),
            }),
          }),
        ]);
      });

      it("ignores a line-up on another day", async () => {
        const team2 = await secondTeam(team.clubId);
        await otherLineUp(team2, "2020-12-13T10:00:00.000+01:00", [player666.id]);

        const validation = await validateLineUp();

        expect(validation.errors).toEqual([]);
        expect(validation.warnings).toEqual([]);
      });

      it("ignores line-ups of other clubs", async () => {
        const otherClub = await ClubBuilder.Create().WithName("club 2").Build();
        const team2 = await secondTeam(otherClub.id);
        await otherLineUp(team2, "2020-12-12T14:00:00.000+01:00", [player666.id]);

        const validation = await validateLineUp();

        expect(validation.errors).toEqual([]);
      });

      it("does not compare with the team's own saved line-up for this encounter", async () => {
        await Assembly.create({
          encounterId: encounter.id,
          teamId: team.id,
          assembly: { single1: player666.id },
        } as Assembly);

        const validation = await validateLineUp();

        expect(validation.errors).toEqual([]);
        expect(validation.warnings).toEqual([]);
      });
    });

    describe("Rule [PlayerOrderRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerOrderRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        const valid = [
          [1, 2],
          [2, 3],
          [3, 4],
        ];

        test.each(valid)("Single %p is better then Single %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`single${p2}`]: player888.id,
            [`single${p1}`]: player777.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-single"
          );
          expect(error).toBeUndefined();
        });

        test.each(valid)("Double %p is  better then Double %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p2}`]: [player777.id, player888.id],
            [`double${p1}`]: [player666.id, player888.id],
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-doubles"
          );
          expect(error).toBeUndefined();
        });

        test.each(valid)("Double %p is not better then Double %p by level", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p2}`]: [player777.id, player888.id],
            [`double${p1}`]: [player666.id, player999.id],
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-highest"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        const invalid = [
          [1, 2],
          [2, 3],
          [3, 4],
        ];

        test.each(invalid)("Single %p is not better then Single %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`single${p1}`]: player888.id,
            [`single${p2}`]: player777.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-single"
          ) as AssemblyValidationError<PlayerOrderRuleSingleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`single${p1}`);
          expect(error?.params?.["game2"]).toBe(`single${p2}`);
          expect(error?.params?.["player1"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["player1"]?.["ranking"]).toBe(8);

          expect(error?.params?.["player2"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["player2"]?.["ranking"]).toBe(7);
        });

        test.each(invalid)("Double %p is better then Double %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p1}`]: [player777.id, player888.id],
            [`double${p2}`]: [player666.id, player888.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-doubles"
          ) as AssemblyValidationError<PlayerOrderRuleDoubleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`double${p1}`);
          expect(error?.params?.["game2"]).toBe(`double${p2}`);
          // Team 1
          expect(error?.params?.["team1player1"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["team1player1"]?.["ranking"]).toBe(7);
          expect(error?.params?.["team1player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team1player2"]?.["ranking"]).toBe(8);

          // Team 2
          expect(error?.params?.["team2player1"]?.["id"]).toBe(player666.id);
          expect(error?.params?.["team2player1"]?.["ranking"]).toBe(6);
          expect(error?.params?.["team2player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team2player2"]?.["ranking"]).toBe(8);
        });

        test.each(invalid)("Double %p is not better then Double %p by level", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p1}`]: [player777.id, player888.id],
            [`double${p2}`]: [player666.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-highest"
          ) as AssemblyValidationError<PlayerOrderRuleDoubleParams>;
          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`double${p1}`);
          expect(error?.params?.["game2"]).toBe(`double${p2}`);
          // Team 1
          expect(error?.params?.["team1player1"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["team1player1"]?.["ranking"]).toBe(7);
          expect(error?.params?.["team1player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team1player2"]?.["ranking"]).toBe(8);

          // Team 2
          expect(error?.params?.["team2player1"]?.["id"]).toBe(player666.id);
          expect(error?.params?.["team2player1"]?.["ranking"]).toBe(6);
          expect(error?.params?.["team2player2"]?.["id"]).toBe(player999.id);
          expect(error?.params?.["team2player2"]?.["ranking"]).toBe(9);
        });
      });
    });

    describe("Rule [TeamSubeventIndexRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(TeamSubeventIndexRule, {
          activated: true,
        });
      });
      describe("valid", () => {
        it("should be valid", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.team-to-strong"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if team index lower then the base", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player111.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.team-to-strong"
          ) as AssemblyValidationError<TeamSubeventIndexRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["teamIndex"]).toBe(50);
          expect(error?.params?.["minIndex"]).toBe(53);
          expect(error?.params?.["maxIndex"]).toBe(70);
        });
      });
    });

    describe("Rule [PlayerCompStatusRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerCompStatusRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.comp-status-html"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if the player doesn't have competition status on true ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.comp-status-html"
          ) as AssemblyValidationError<PlayerCompStatusRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });

        it("marks the errors blocking when the rule is set to blocking (BAD-452)", async () => {
          await service.clearRules();
          await Rule.destroy({ where: { group: service.group, name: PlayerCompStatusRule.name } });
          await service.registerRule(PlayerCompStatusRule, {
            activated: true,
            meta: { blocking: true },
          });

          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation.blocked).toBe(true);
          expect(validation.errors).toEqual([
            expect.objectContaining({
              message: "all.competition.team-assembly.errors.comp-status-html",
              blocking: true,
            }),
          ]);
        });

        it("does not block by default (BAD-452)", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation.valid).toBe(false);
          expect(validation.blocked).toBe(false);
          expect(validation.errors?.some((e) => e.blocking)).toBe(false);
        });

        it("should be invalid if the players doesn't have competition status on true ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player111.id,
            single2: player555.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const errors = validation.errors?.filter(
            (e) => e.message === "all.competition.team-assembly.errors.comp-status-html"
          );

          expect(errors).toBeDefined();
          expect(errors?.length).toBe(2);
        });
      });
    });

    describe("Rule [PlayerMaxGamesRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerMaxGamesRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid single", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-single-games"
          );
          expect(error).toBeUndefined();
        });

        it("should be valid double", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player666.id, player888.id],
            double3: [player777.id, player999.id],
            double4: [player888.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-double-games"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if the player has more then 1 single game ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player555.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-single-games"
          ) as AssemblyValidationError<PlayerMaxGamesRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });

        it("should be invalid if the player has more then 2 doubles", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player666.id, player888.id],
            double3: [player666.id, player999.id],
            double4: [player888.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-double-games"
          ) as AssemblyValidationError<PlayerMaxGamesRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player666.id);
        });
      });
    });

    describe("Rule [PlayerGenderRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerGenderRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid single", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player666.id, player888.id],
            double3: [player777.id, player999.id],
            double4: [player888.id, player999.id],
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) =>
              e.message === "all.competition.team-assembly.errors.player-genders" ||
              e.message === "all.competition.team-assembly.errors.player-gender"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        // const games = [[1], [2], [3], [4]];
        const games = [[2]];

        test.each(games)("should be invalid single if the player the wrong gender", async (g) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`single${g}`]: player555.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-gender"
          ) as AssemblyValidationError<PlayerGenderRuleIndividualParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });

        test.each(games)("should be invalid double if the player the wrong gender", async (g) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${g}`]: [player555.id, player666.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-gender"
          ) as AssemblyValidationError<PlayerGenderRuleIndividualParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });
      });
    });
  });

  describe("Mixed team checks", () => {
    let player555: Player;

    let player666: Player;
    let player777: Player;
    let player888: Player;
    let player999: Player;

    let team1: Team;
    let team2: Team;

    beforeEach(async () => {
      const player555B = PlayerBuilder.Create()
        .WithName("player 5 - 5 - 5", "team 1")
        .WithCompetitionStatus(false)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(5, 5, 5)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player666B = PlayerBuilder.Create()
        .WithName("player 6 - 6 - 6", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("M")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(6, 6, 6)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player777B = PlayerBuilder.Create()
        .WithName("player 7 - 7 - 7", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("M")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(7, 7, 7)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player888B = PlayerBuilder.Create()
        .WithName("player 8 - 8 - 8", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(8, 8, 8)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player999B = PlayerBuilder.Create()
        .WithName("player 9 - 9 - 9", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(9, 9, 9)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const team1B = TeamBuilder.Create(SubEventTypeEnum.MX)
        .WithTeamNumber(1)
        .WithSeason(event.season)
        .WithName("team 1");
      const team2B = TeamBuilder.Create(SubEventTypeEnum.MX)
        .WithTeamNumber(2)
        .WithSeason(event.season)
        .WithName("team 2");

      const entry = EventCompetitionEntryBuilder.Create("competition")
        .WithDrawId(draw.id)
        .WithSubEventId(subEvent.id)
        .WithBasePlayer(player666B, 6, 6, 6)
        .WithBasePlayer(player777B, 7, 7, 7)
        .WithBasePlayer(player888B, 8, 8, 8)
        .WithBasePlayer(player999B, 9, 9, 9)
        .WithBaseIndex(60);

      await ClubBuilder.Create()
        .WithName("club 1")
        .WithTeam(
          team1B
            .WithPlayer(player777B, TeamMembershipType.REGULAR)
            .WithPlayer(player888B, TeamMembershipType.REGULAR)
            .WithPlayer(player999B, TeamMembershipType.REGULAR)
            .WithPlayer(player666B, TeamMembershipType.REGULAR)
            .WithEntry(entry)
        )
        .WithTeam(
          team2B
            .WithPlayer(player777B, TeamMembershipType.REGULAR)
            .WithPlayer(player888B, TeamMembershipType.REGULAR)
            .WithPlayer(player999B, TeamMembershipType.REGULAR)
            .WithPlayer(player666B, TeamMembershipType.REGULAR)
            .WithEntry(entry)
        )
        .Build();

      player555 = await player555B.Build();
      player666 = await player666B.Build();
      player777 = await player777B.Build();
      player888 = await player888B.Build();
      player999 = await player999B.Build();

      team1 = await team1B.Build();
      team2 = await team2B.Build();
    });
    describe("Rule [PlayerOrderRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerOrderRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("Double 3 is better then Double 4", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double3: [player666.id, player999.id],
            double4: [player777.id, player888.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-highest"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        const invalid = [
          [1, 2],
          [3, 4],
        ];

        test.each(invalid)("Single %p is not better then Single %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            [`single${p1}`]: player888.id,
            [`single${p2}`]: player777.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-single"
          ) as AssemblyValidationError<PlayerOrderRuleSingleParams>;
          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`single${p1}`);
          expect(error?.params?.["game2"]).toBe(`single${p2}`);
          expect(error?.params?.["player1"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["player1"]?.["ranking"]).toBe(8);

          expect(error?.params?.["player2"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["player2"]?.["ranking"]).toBe(7);
        });

        it("Mixed double is better then other", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double3: [player777.id, player888.id],
            double4: [player666.id, player888.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-doubles"
          ) as AssemblyValidationError<PlayerOrderRuleDoubleParams>;
          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`mix3`);
          expect(error?.params?.["game2"]).toBe(`mix4`);
          // Team 1
          expect(error?.params?.["team1player1"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["team1player1"]?.["ranking"]).toBe(7);
          expect(error?.params?.["team1player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team1player2"]?.["ranking"]).toBe(8);

          // Team 2
          expect(error?.params?.["team2player1"]?.["id"]).toBe(player666.id);
          expect(error?.params?.["team2player1"]?.["ranking"]).toBe(6);
          expect(error?.params?.["team2player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team2player2"]?.["ranking"]).toBe(8);
        });

        it("Mixed double is better then other by level", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double3: [player777.id, player888.id],
            double4: [player666.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-highest"
          ) as AssemblyValidationError<PlayerOrderRuleDoubleParams>;
          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`mix3`);
          expect(error?.params?.["game2"]).toBe(`mix4`);
          // Team 1
          expect(error?.params?.["team1player1"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["team1player1"]?.["ranking"]).toBe(7);
          expect(error?.params?.["team1player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team1player2"]?.["ranking"]).toBe(8);

          // Team 2
          expect(error?.params?.["team2player1"]?.["id"]).toBe(player666.id);
          expect(error?.params?.["team2player1"]?.["ranking"]).toBe(6);
          expect(error?.params?.["team2player2"]?.["id"]).toBe(player999.id);
          expect(error?.params?.["team2player2"]?.["ranking"]).toBe(9);
        });
      });
    });

    describe("Rule [PlayerMaxGamesRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerMaxGamesRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid doubles", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double1: [player666.id, player888.id],
            double2: [player777.id, player999.id],
            double3: [player666.id, player777.id],
            double4: [player888.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-double-games"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if the player has more then 1 mixed", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double3: [player666.id, player999.id],
            double4: [player888.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-mix-games"
          ) as AssemblyValidationError<PlayerMaxGamesRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player999.id);
        });
      });
    });

    describe("Rule [PlayerGenderRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerGenderRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid doubles", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player888.id, player999.id],
            double3: [player666.id, player888.id],
            double4: [player777.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) =>
              e.message === "all.competition.team-assembly.errors.player-genders" ||
              e.message === "all.competition.team-assembly.errors.player-gender"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if a mixed 3 has 2 of the same gender", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double3: [player666.id, player777.id],
            double4: [player888.id, player777.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-genders"
          ) as AssemblyValidationError<PlayerGenderRulePartnerParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player2"]?.["gender"]).toBe(player777.gender);
          expect(error?.params?.["game"]).toBe("double3");
        });

        it("should be invalid if a mixed 4 has 2 of the same gender", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            double3: [player666.id, player999.id],
            double4: [player888.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-genders"
          ) as AssemblyValidationError<PlayerGenderRulePartnerParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player2"]?.["gender"]).toBe(player999.gender);
          expect(error?.params?.["game"]).toBe("double4");
        });
      });
    });

    describe("Rule [PlayerMinLevelRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerMinLevelRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team2?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-min-level"
          );
          expect(error).toBeUndefined();
        });

        it("first team should always be valid", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team1?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-min-level"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if the player has a lower ranking then the subevent ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team2?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-min-level"
          ) as AssemblyValidationError<PlayerMinLevelRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });
      });
    });
  });

  describe("Multiple teams in club", () => {
    let player555: Player;

    let playerT1r666: Player;
    let playerT1r777: Player;
    let playerT1r888: Player;
    let playerT1r999: Player;

    let playerT2r666: Player;
    let playerT2r777: Player;
    let playerT2r888: Player;
    let playerT2r999: Player;

    let teamA: Team;
    let teamB: Team;

    beforeEach(async () => {
      const player555B = PlayerBuilder.Create()
        .WithName("player 5 - 5 - 5", "team 1")
        .WithCompetitionStatus(false)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(5, 5, 5)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT1r666B = PlayerBuilder.Create()
        .WithName("player 6 - 6 - 6", "team A")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(6, 6, 6)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT1r777B = PlayerBuilder.Create()
        .WithName("player 7 - 7 - 7", "team A")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(7, 7, 7)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT1r888B = PlayerBuilder.Create()
        .WithName("player 8 - 8 - 8", "team A")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(8, 8, 8)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT1r999B = PlayerBuilder.Create()
        .WithName("player 9 - 9 - 9", "team A")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(9, 9, 9)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT2r666B = PlayerBuilder.Create()
        .WithName("player 6 - 6 - 6", "team B")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(6, 6, 6)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT2r777B = PlayerBuilder.Create()
        .WithName("player 7 - 7 - 7", "team B")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(7, 7, 7)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT2r888B = PlayerBuilder.Create()
        .WithName("player 8 - 8 - 8", "team B")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(8, 8, 8)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const playerT2r999B = PlayerBuilder.Create()
        .WithName("player 9 - 9 - 9", "team B")
        .WithCompetitionStatus(true)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(9, 9, 9)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const teamAB = TeamBuilder.Create(SubEventTypeEnum.M)
        .WithTeamNumber(1)
        .WithSeason(event.season)
        .WithName("team 1");
      const teamBB = TeamBuilder.Create(SubEventTypeEnum.M)
        .WithTeamNumber(2)
        .WithSeason(event.season)
        .WithName("team 2");

      await ClubBuilder.Create()
        .WithName("club 1")
        .WithTeam(
          teamAB
            .WithPlayer(playerT1r777B, TeamMembershipType.REGULAR)
            .WithPlayer(playerT1r888B, TeamMembershipType.REGULAR)
            .WithPlayer(playerT1r999B, TeamMembershipType.REGULAR)
            .WithPlayer(playerT1r666B, TeamMembershipType.REGULAR)
            .WithEntry(
              EventCompetitionEntryBuilder.Create(
                "competition",
                "287a088e-14b1-47c5-9086-e728c6615664"
              )
                .WithDrawId(draw.id)
                .WithSubEventId(subEvent.id)
                .WithBasePlayer(playerT1r666B, 6, 6, 6)
                .WithBasePlayer(playerT1r777B, 7, 7, 7)
                .WithBasePlayer(playerT1r888B, 8, 8, 8)
                .WithBasePlayer(playerT1r999B, 9, 9, 9)
                .WithBaseIndex(60)
            )
        )

        .WithTeam(
          teamBB
            .WithPlayer(playerT2r777B, TeamMembershipType.REGULAR)
            .WithPlayer(playerT2r888B, TeamMembershipType.REGULAR)
            .WithPlayer(playerT2r999B, TeamMembershipType.REGULAR)
            .WithPlayer(playerT2r666B, TeamMembershipType.REGULAR)
            .WithEntry(
              EventCompetitionEntryBuilder.Create(
                "competition",
                "246f21b8-8eab-4597-b9c5-4ef712991cc3"
              )
                .WithDrawId(draw.id)
                .WithSubEventId(subEvent.id)
                .WithBasePlayer(playerT2r666B, 6, 6, 6)
                .WithBasePlayer(playerT2r777B, 7, 7, 7)
                .WithBasePlayer(playerT2r888B, 8, 8, 8)
                .WithBasePlayer(playerT2r999B, 9, 9, 9)
                .WithBaseIndex(60)
            )
        )
        .Build();

      player555 = await player555B.Build();

      playerT1r666 = await playerT1r666B.Build();
      playerT1r777 = await playerT1r777B.Build();
      playerT1r888 = await playerT1r888B.Build();
      playerT1r999 = await playerT1r999B.Build();

      playerT2r666 = await playerT2r666B.Build();
      playerT2r777 = await playerT2r777B.Build();
      playerT2r888 = await playerT2r888B.Build();
      playerT2r999 = await playerT2r999B.Build();

      teamA = await teamAB.Build();
      teamB = await teamBB.Build();
    });

    describe("Rule [TeamBaseIndexRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(TeamBaseIndexRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("First team is allowed to have higher team index then base", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: teamA?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: playerT1r777.id,
            single3: playerT1r888.id,
            single4: playerT1r999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.team-index"
          );
          expect(error).toBeUndefined();
        });

        it("Second team not", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: teamA?.id,
            encounterId: encounter.id,
            single1: playerT1r666.id,
            single2: playerT1r777.id,
            single3: playerT1r888.id,
            single4: playerT1r999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();
        });
      });

      describe("invalid", () => {
        it.skip("Second team not", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: teamB?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: playerT1r777.id,
            single3: playerT1r888.id,
            single4: playerT1r999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.team-index"
          ) as AssemblyValidationError<TeamBaseIndexRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["teamIndex"]).toBe(58);
          expect(error?.params?.["baseIndex"]).toBe(60);
        });
      });
    });

    describe("Rule [TeamClubBaseRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(TeamClubBaseRule, {
          activated: true,
        });
      });

      describe("invalid", () => {
        it("Second team not", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: teamA?.id,
            encounterId: encounter.id,
            single1: playerT2r666.id,
            single2: playerT1r777.id,
            single3: playerT1r888.id,
            single4: playerT1r999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.club-base-other-team"
          ) as AssemblyValidationError<TeamClubBaseRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(playerT2r666.id);
        });
      });
    });

    describe("Rule [PlayerMinLevelRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerMinLevelRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: teamA?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: playerT1r777.id,
            single3: playerT1r888.id,
            single4: playerT1r999.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-min-level"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if the player doesn't have competition status on true ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: teamB?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: playerT2r777.id,
            single3: playerT2r888.id,
            single4: playerT2r999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-min-level"
          ) as AssemblyValidationError<PlayerMinLevelRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });
      });
    });
  });

  describe("Doubles Female team checks", () => {
    let player666: Player;
    let player555: Player;
    let player777: Player;
    let player888: Player;
    let player999: Player;

    let player111: Player;

    let team: Team;

    beforeEach(async () => {
      player111 = await PlayerBuilder.Create()
        .WithName("player 1 - 1 - 1", "team 1")
        .WithCompetitionStatus(false)
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(1, 1, 1)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        )
        .Build();

      const player555B = PlayerBuilder.Create()
        .WithName("player 5 - 5 - 5", "team 1")
        .WithCompetitionStatus(false)
        .WithGender("M")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(5, 5, 5)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player666B = PlayerBuilder.Create()
        .WithName("player 6 - 6 - 6", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(6, 6, 6)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player777B = PlayerBuilder.Create()
        .WithName("player 7 - 7 - 7", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(7, 7, 7)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player888B = PlayerBuilder.Create()
        .WithName("player 8 - 8 - 8", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(8, 8, 8)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const player999B = PlayerBuilder.Create()
        .WithName("player 9 - 9 - 9", "team 1")
        .WithCompetitionStatus(true)
        .WithGender("F")
        .WithRanking(
          RankingPlaceBuilder.Create()
            .WithSystemId(system.id)
            .WithRanking(9, 9, 9)
            .WithUpdatePossible(true)
            .WithDate(new Date("2020-05-04"))
        );

      const teamB = TeamBuilder.Create(SubEventTypeEnum.F)
        .WithName("team 1")
        .WithSeason(event.season)
        .WithTeamNumber(1);

      await ClubBuilder.Create()
        .WithName("club 1")
        .WithTeam(
          teamB
            .WithPlayer(player777B, TeamMembershipType.REGULAR)
            .WithPlayer(player888B, TeamMembershipType.REGULAR)
            .WithPlayer(player999B, TeamMembershipType.REGULAR)
            .WithPlayer(player666B, TeamMembershipType.REGULAR)
            .WithEntry(
              EventCompetitionEntryBuilder.Create("competition")
                .WithDrawId(draw.id)
                .WithSubEventId(subEvent.id)
                .WithBasePlayer(player666B, 6, 6, 6)
                .WithBasePlayer(player777B, 7, 7, 7)
                .WithBasePlayer(player888B, 8, 8, 8)
                .WithBasePlayer(player999B, 9, 9, 9)
                .WithBaseIndex(60)
            )
        )
        .Build();

      player555 = await player555B.Build();
      player666 = await player666B.Build();
      player777 = await player777B.Build();
      player888 = await player888B.Build();
      player999 = await player999B.Build();

      team = await teamB.Build();
    });

    it("should be a valid assembly", async () => {
      const validation = await service.validate({
        systemId: system.id,
        teamId: team?.id,
        encounterId: encounter.id,
        single1: player666.id,
        single2: player777.id,
        single3: player888.id,
        single4: player999.id,
        double1: [player666.id, player777.id],
        double2: [player666.id, player888.id],
        double3: [player777.id, player999.id],
        double4: [player888.id, player999.id],
      });

      expect(validation).toBeDefined();
      expect(validation.valid).toBeTruthy();
    });

    describe("Rule [PlayerOrderRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerOrderRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        const valid = [
          [1, 2],
          [2, 3],
          [3, 4],
        ];

        test.each(valid)("Single %p is better then Single %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`single${p2}`]: player888.id,
            [`single${p1}`]: player777.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-single"
          );
          expect(error).toBeUndefined();
        });

        test.each(valid)("Double %p is  better then Double %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p2}`]: [player777.id, player888.id],
            [`double${p1}`]: [player666.id, player888.id],
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-doubles"
          );
          expect(error).toBeUndefined();
        });

        test.each(valid)("Double %p is not better then Double %p by level", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p2}`]: [player777.id, player888.id],
            [`double${p1}`]: [player666.id, player999.id],
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-highest"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        const invalid = [
          [1, 2],
          [2, 3],
          [3, 4],
        ];

        test.each(invalid)("Single %p is not better then Single %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`single${p1}`]: player888.id,
            [`single${p2}`]: player777.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-single"
          ) as AssemblyValidationError<PlayerOrderRuleSingleParams>;
          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`single${p1}`);
          expect(error?.params?.["game2"]).toBe(`single${p2}`);
          expect(error?.params?.["player1"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["player1"]?.["ranking"]).toBe(8);

          expect(error?.params?.["player2"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["player2"]?.["ranking"]).toBe(7);
        });

        test.each(invalid)("Double %p is better then Double %p", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p1}`]: [player777.id, player888.id],
            [`double${p2}`]: [player666.id, player888.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-doubles"
          ) as AssemblyValidationError<PlayerOrderRuleDoubleParams>;
          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`double${p1}`);
          expect(error?.params?.["game2"]).toBe(`double${p2}`);
          // Team 1
          expect(error?.params?.["team1player1"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["team1player1"]?.["ranking"]).toBe(7);
          expect(error?.params?.["team1player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team1player2"]?.["ranking"]).toBe(8);

          // Team 2
          expect(error?.params?.["team2player1"]?.["id"]).toBe(player666.id);
          expect(error?.params?.["team2player1"]?.["ranking"]).toBe(6);
          expect(error?.params?.["team2player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team2player2"]?.["ranking"]).toBe(8);
        });

        test.each(invalid)("Double %p is not better then Double %p by level", async (p1, p2) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${p1}`]: [player777.id, player888.id],
            [`double${p2}`]: [player666.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-order-highest"
          ) as AssemblyValidationError<PlayerOrderRuleDoubleParams>;
          expect(error).toBeDefined();
          expect(error?.params?.["game1"]).toBe(`double${p1}`);
          expect(error?.params?.["game2"]).toBe(`double${p2}`);
          // Team 1
          expect(error?.params?.["team1player1"]?.["id"]).toBe(player777.id);
          expect(error?.params?.["team1player1"]?.["ranking"]).toBe(7);
          expect(error?.params?.["team1player2"]?.["id"]).toBe(player888.id);
          expect(error?.params?.["team1player2"]?.["ranking"]).toBe(8);

          // Team 2
          expect(error?.params?.["team2player1"]?.["id"]).toBe(player666.id);
          expect(error?.params?.["team2player1"]?.["ranking"]).toBe(6);
          expect(error?.params?.["team2player2"]?.["id"]).toBe(player999.id);
          expect(error?.params?.["team2player2"]?.["ranking"]).toBe(9);
        });
      });
    });

    describe("Rule [TeamSubeventIndexRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(TeamSubeventIndexRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.team-to-strong"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if team index lower then the base", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player111.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.team-to-strong"
          ) as AssemblyValidationError<TeamSubeventIndexRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["teamIndex"]).toBe(50);
          expect(error?.params?.["minIndex"]).toBe(53);
          expect(error?.params?.["maxIndex"]).toBe(70);
        });
      });
    });

    describe("Rule [PlayerCompStatusRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerCompStatusRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.comp-status-html"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if the player doesn't have competition status on true ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.comp-status-html"
          ) as AssemblyValidationError<PlayerCompStatusRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });

        it("should be invalid if the players doesn't have competition status on true ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player111.id,
            single2: player555.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const errors = validation.errors?.filter(
            (e) => e.message === "all.competition.team-assembly.errors.comp-status-html"
          );

          expect(errors).toBeDefined();
          expect(errors?.length).toBe(2);
        });
      });
    });

    describe("Rule [PlayerMaxGamesRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerMaxGamesRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid single", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-single-games"
          );
          expect(error).toBeUndefined();
        });

        it("should be valid double", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player666.id, player888.id],
            double3: [player777.id, player999.id],
            double4: [player888.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-double-games"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        it("should be invalid if the player has more then 1 single game ", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            single1: player555.id,
            single2: player555.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-single-games"
          ) as AssemblyValidationError<PlayerMaxGamesRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });

        it("should be invalid if the player has more then 2 doubles", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player666.id, player888.id],
            double3: [player666.id, player999.id],
            double4: [player888.id, player999.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-max-double-games"
          ) as AssemblyValidationError<PlayerMaxGamesRuleParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player666.id);
        });
      });
    });

    describe("Rule [PlayerGenderRule]", () => {
      beforeEach(async () => {
        await service.clearRules();
        await service.registerRule(PlayerGenderRule, {
          activated: true,
        });
      });

      describe("valid", () => {
        it("should be valid single", async () => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            double1: [player666.id, player777.id],
            double2: [player666.id, player888.id],
            double3: [player777.id, player999.id],
            double4: [player888.id, player999.id],
            single1: player666.id,
            single2: player777.id,
            single3: player888.id,
            single4: player999.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeTruthy();

          const error = validation.errors?.find(
            (e) =>
              e.message === "all.competition.team-assembly.errors.player-genders" ||
              e.message === "all.competition.team-assembly.errors.player-gender"
          );
          expect(error).toBeUndefined();
        });
      });

      describe("invalid", () => {
        // const games = [[1], [2], [3], [4]];
        const games = [[2]];

        test.each(games)("should be invalid single if the player the wrong gender", async (g) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`single${g}`]: player555.id,
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-gender"
          ) as AssemblyValidationError<PlayerGenderRuleIndividualParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });

        test.each(games)("should be invalid double if the player the wrong gender", async (g) => {
          const validation = await service.validate({
            systemId: system.id,
            teamId: team?.id,
            encounterId: encounter.id,
            [`double${g}`]: [player555.id, player666.id],
          });

          expect(validation).toBeDefined();
          expect(validation.valid).toBeFalsy();

          const error = validation.errors?.find(
            (e) => e.message === "all.competition.team-assembly.errors.player-gender"
          ) as AssemblyValidationError<PlayerGenderRuleIndividualParams>;

          expect(error).toBeDefined();
          expect(error?.params?.["player"]?.["id"]).toBe(player555.id);
        });
      });
    });
  });

  /**
   * National encounters are not entered in Badman: they are played on paper
   * and entered in toernooi.nl, under C300 instead of C320 (Badminton
   * Vlaanderen, S4-V12, BAD-457). Badman keeps the line-up screen for
   * national teams but applies no C320 check to them. Whether an encounter is
   * national follows the event's level: the sync gives the team type NATIONAL
   * to every team whose name has no H, D or G, also outside the national
   * competition. Synced divisions have no maximum level.
   */
  describe("National team (BAD-457)", () => {
    const setup = async (level: LevelType, teamType: SubEventTypeEnum) => {
      const drawB = DrawCompetitionBuilder.Create().WithName(`${level} draw`);
      const encounterB = EncounterCompetitionBuilder.Create();
      // No maximum level, as for a synced division.
      const subEventB = SubEventCompetitionBuilder.Create(teamType, `${level} division`);

      await EventCompetitionBuilder.Create(level)
        .WithYear(2020)
        .WithName(`${level} event`)
        .WithSubEvent(subEventB.WithDraw(drawB.WithEnouncter(encounterB)))
        .Build();

      const ranked = (name: string, gender: "M" | "F", rank: number) =>
        PlayerBuilder.Create()
          .WithName(name, level)
          .WithCompetitionStatus(true)
          .WithGender(gender)
          .WithRanking(
            RankingPlaceBuilder.Create()
              .WithSystemId(system.id)
              .WithRanking(rank, rank, rank)
              .WithUpdatePossible(true)
              .WithDate(new Date("2020-05-04"))
          );

      const strongB = ranked("strong", "M", 2);
      const weakB = ranked("weak", "M", 4);
      const other1B = ranked("other 1", "F", 2);
      const other2B = ranked("other 2", "F", 3);

      const subEventDb = await subEventB.Build();
      const drawDb = await drawB.Build();
      const teamB = TeamBuilder.Create(teamType)
        .WithTeamNumber(1)
        .WithSeason(event.season)
        .WithName(`${level} team`);

      await ClubBuilder.Create()
        .WithName(`${level} club`)
        .WithTeam(
          teamB
            .WithPlayer(strongB, TeamMembershipType.REGULAR)
            .WithPlayer(weakB, TeamMembershipType.REGULAR)
            .WithPlayer(other1B, TeamMembershipType.REGULAR)
            .WithPlayer(other2B, TeamMembershipType.REGULAR)
            .WithEntry(
              EventCompetitionEntryBuilder.Create("competition")
                .WithDrawId(drawDb.id)
                .WithSubEventId(subEventDb.id)
                .WithBasePlayer(strongB, 2, 2, 2)
                .WithBasePlayer(weakB, 4, 4, 4)
                .WithBasePlayer(other1B, 2, 2, 2)
                .WithBasePlayer(other2B, 3, 3, 3)
            )
        )
        .Build();

      const [strong, weak, other1, other2] = await Promise.all([
        strongB.Build(),
        weakB.Build(),
        other1B.Build(),
        other2B.Build(),
      ]);
      const team = await teamB.Build();
      const encounterDb = await encounterB.Build();

      // Under C320 this line-up is wrong in several ways: the weaker player
      // plays the first single, one player plays three doubles, and a man and
      // a woman are compared in the order.
      return service.validate({
        systemId: system.id,
        teamId: team.id,
        encounterId: encounterDb.id,
        single1: weak.id,
        single2: strong.id,
        single3: other2.id,
        single4: other1.id,
        double1: [weak.id, strong.id],
        double2: [weak.id, other1.id],
        double3: [weak.id, other2.id],
      });
    };

    it("applies no C320 check in a national event and does not fail without a maximum level", async () => {
      const validation = await setup(LevelType.NATIONAL, SubEventTypeEnum.NATIONAL);

      expect(validation.valid).toBe(true);
      expect(validation.errors).toEqual([]);
      expect(validation.warnings).toEqual([]);
      // The screen keeps its data.
      expect(validation.titularsIndex).toEqual(expect.any(Number));
    });

    it("never blocks a national line-up, also when a rule is set to blocking (BAD-452)", async () => {
      await service.clearRules();
      await Rule.destroy({ where: { group: service.group, name: PlayerOrderRule.name } });
      await service.registerRule(PlayerOrderRule, { activated: true, meta: { blocking: true } });

      const national = await setup(LevelType.NATIONAL, SubEventTypeEnum.NATIONAL);
      expect(national.blocked).toBe(false);
      expect(national.errors).toEqual([]);

      const provincial = await setup(LevelType.PROV, SubEventTypeEnum.M);
      expect(provincial.blocked).toBe(true);
    });

    it("still checks a team the sync typed NATIONAL in an event that is not national", async () => {
      const validation = await setup(LevelType.PROV, SubEventTypeEnum.NATIONAL);

      expect(validation.valid).toBe(false);
      expect(validation.errors?.map((e) => e.message)).toEqual(
        expect.arrayContaining([
          "all.competition.team-assembly.errors.player-order-single",
          "all.competition.team-assembly.errors.player-max-double-games",
        ])
      );
    });

    it("still runs the other checks in a division without a maximum level", async () => {
      const validation = await setup(LevelType.PROV, SubEventTypeEnum.M);

      expect(validation.valid).toBe(false);
      expect(validation.errors?.length).toBeGreaterThan(0);
    });
  });
});
