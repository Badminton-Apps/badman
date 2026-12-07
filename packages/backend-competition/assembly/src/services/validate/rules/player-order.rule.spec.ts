import { Player } from "@badman/backend-database";
import { DisciplineLevels, SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { PlayerOrderRule } from "./player-order.rule";

/**
 * The order of the players follows their ranking on the playing date of the
 * encounter (C320 art. 51§2, 55§1; Badminton Vlaanderen, BAD-407, A4), also
 * when the line-up is checked after a player went up.
 */
const player = (id: string, lastSingle: number) =>
  ({ id, fullName: id, rankingLastPlaces: [{ single: lastSingle }] }) as unknown as Player;

const singles = (orderLevels: Map<string, DisciplineLevels>) =>
  ({
    type: SubEventTypeEnum.M,
    system: { amountOfLevels: 12 },
    single1: player("a", 9),
    single2: player("b", 5),
    orderLevels,
  }) as unknown as AssemblyValidationData;

const levels = (single: number): DisciplineLevels => ({ single, double: 12, mix: 12 });

describe("PlayerOrderRule (BAD-407)", () => {
  it("uses the levels on the playing date, not the current ones", async () => {
    // On the playing date a (6) was stronger than b (7); since then b went up.
    const result = await new PlayerOrderRule().validate(
      singles(
        new Map([
          ["a", levels(6)],
          ["b", levels(7)],
        ])
      )
    );
    expect(result.valid).toBe(true);
  });

  it("reports an order that was wrong on the playing date", async () => {
    const result = await new PlayerOrderRule().validate(
      singles(
        new Map([
          ["a", levels(8)],
          ["b", levels(7)],
        ])
      )
    );
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]?.params).toMatchObject({
      player1: { id: "a", ranking: 8 },
      player2: { id: "b", ranking: 7 },
    });
  });

  it("gives a player without levels the lowest level", async () => {
    const result = await new PlayerOrderRule().validate(singles(new Map([["b", levels(11)]])));
    expect(result.valid).toBe(false);
    expect(result.errors?.[0]?.params).toMatchObject({ player1: { id: "a", ranking: 12 } });
  });
});
