import { EncounterCompetition, Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData, OtherLineUp } from "../../../models";
import { PlayerOtherLineUpRule } from "./player-other-line-up.rule";

/**
 * A player who takes part in two encounters at the same time loses all his
 * matches (C320 art. 53§5, 73-74). Badman does not know when an encounter
 * ends. Badminton Vlaanderen (BAD-454, S4-V8, S4-V27): a player on two
 * line-ups of the same day with less than 2h30 between the start times gives
 * an error, 2h30 or more a warning. The line-up is saved either way.
 *
 * Example from the question: Sarah is on the line-up of 1D on Saturday 12
 * December 2026 at 14:00.
 */
const player = (id: string) => ({ id, fullName: id }) as unknown as Player;
const sarah = player("sarah");
const other = player("other");

const otherLineUp = (time: string, playerIds = ["sarah"]): OtherLineUp => ({
  encounterId: "encounter-1d",
  date: new Date(`2026-12-12T${time}:00+01:00`),
  time,
  home: { id: "home", name: "Smash 1D" },
  away: { id: "away", name: "Shuttle 2D" },
  team: { id: "team-1d", name: "Smash 1D" },
  playerIds,
});

/** The line-up of 2G being checked, at `time` on 12 December 2026. */
const lineUp2G = (
  time: string,
  lineUps: OtherLineUp[],
  data: Partial<AssemblyValidationData> = {}
) =>
  ({
    type: SubEventTypeEnum.MX,
    encounter: {
      id: "encounter-2g",
      date: new Date(`2026-12-12T${time}:00+01:00`),
    } as EncounterCompetition,
    single3: sarah,
    otherLineUps: lineUps,
    ...data,
  }) as AssemblyValidationData;

const validate = (data: AssemblyValidationData) => new PlayerOtherLineUpRule().validate(data);

const expectedParams = {
  player: { id: "sarah", fullName: "sarah" },
  team: { id: "team-1d", name: "Smash 1D" },
  encounter: {
    id: "encounter-1d",
    date: new Date("2026-12-12T14:00:00+01:00").toISOString(),
    time: "14:00",
    home: { id: "home", name: "Smash 1D" },
    away: { id: "away", name: "Shuttle 2D" },
  },
};

describe("PlayerOtherLineUpRule (C320 art. 53§5, 73-74)", () => {
  it.each(["14:00", "16:00", "16:29"])(
    "reports an error for another line-up at 14:00 when 2G starts at %s",
    async (time) => {
      const result = await validate(lineUp2G(time, [otherLineUp("14:00")]));
      expect(result.valid).toBe(false);
      expect(result.warnings).toEqual([]);
      expect(result.errors).toEqual([
        {
          message: "all.competition.team-assembly.errors.player-other-line-up",
          params: expectedParams,
        },
      ]);
    }
  );

  it.each(["16:30", "17:00"])(
    "warns for another line-up at 14:00 when 2G starts at %s",
    async (time) => {
      const result = await validate(lineUp2G(time, [otherLineUp("14:00")]));
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([
        {
          message: "all.competition.team-assembly.warnings.player-other-line-up",
          params: expectedParams,
        },
      ]);
    }
  );

  it("also compares with a line-up that starts later", async () => {
    const result = await validate(lineUp2G("12:00", [otherLineUp("14:00")]));
    expect(result.valid).toBe(false);
  });

  it("also checks substitutes", async () => {
    const result = await validate(
      lineUp2G("16:00", [otherLineUp("14:00")], { single3: undefined, subtitudes: [sarah] })
    );
    expect(result.valid).toBe(false);
  });

  it("names a player once per other line-up, also when they play several matches", async () => {
    const result = await validate(
      lineUp2G("16:00", [otherLineUp("14:00")], {
        double2: [sarah, other] as [Player, Player],
        double4: [other, sarah] as [Player, Player],
      })
    );
    expect(result.errors).toHaveLength(1);
  });

  it("gives no message for players who are not on the other line-up", async () => {
    const result = await validate(lineUp2G("16:00", [otherLineUp("14:00", ["someone-else"])]));
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("gives no message without other line-ups", async () => {
    const result = await validate(lineUp2G("16:00", []));
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("gives no message for an encounter without a date", async () => {
    const result = await validate(
      lineUp2G("16:00", [otherLineUp("14:00")], { encounter: undefined })
    );
    expect(result.valid).toBe(true);
  });
});
