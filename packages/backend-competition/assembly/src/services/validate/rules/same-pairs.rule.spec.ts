import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../../../models";
import { SamePairsRule } from "./same-pairs.rule";

/**
 * In men's and women's encounters two matches between the same pairs of both
 * teams are not allowed; the referee then swaps the visitors' pairs at the
 * start time (C320 art. 75§5; BAD-461). So Badman warns, once both line-ups
 * are saved, and never blocks.
 *
 * Match i is pair i of one team against pair i of the other team. The same
 * pairs meet twice when both teams field the same pair in the same two
 * doubles.
 */
const SAME_PAIRS = "all.competition.team-assembly.warnings.same-pairs";

const p = (id: string) => ({ id, fullName: id }) as unknown as Player;
const [a, b, c, d, e, f] = ["a", "b", "c", "d", "e", "f"].map(p);

const lineUp = (
  own: [Player, Player][],
  opponent: (string[] | undefined)[] | undefined,
  type = SubEventTypeEnum.M
) =>
  ({
    type,
    double1: own[0],
    double2: own[1],
    double3: own[2],
    double4: own[3],
    opponentDoubles: opponent,
  }) as unknown as AssemblyValidationData;

const validate = (data: AssemblyValidationData) => new SamePairsRule().validate(data);

describe("SamePairsRule (C320 art. 75§5, BAD-461)", () => {
  it("warns when both teams field the same pair in the same two doubles, without blocking", async () => {
    // a+b play doubles 1 and 2, and so do x+y.
    const result = await validate(
      lineUp(
        [
          [a, b],
          [a, b],
          [c, d],
          [e, f],
        ],
        [
          ["x", "y"],
          ["y", "x"],
          ["z", "w"],
          ["u", "v"],
        ]
      )
    );
    expect(result).toEqual({
      valid: true,
      warnings: [{ message: SAME_PAIRS, params: { game1: "double1", game2: "double2" } }],
    });
  });

  it("accepts a repeated pair when the opponent's pairs differ in those doubles", async () => {
    const result = await validate(
      lineUp(
        [
          [a, b],
          [a, b],
          [c, d],
          [e, f],
        ],
        [
          ["x", "y"],
          ["x", "z"],
          ["y", "z"],
          ["u", "v"],
        ]
      )
    );
    expect(result.warnings).toEqual([]);
  });

  it("accepts the same pairs in different doubles", async () => {
    // a+b in doubles 1 and 3, x+y in doubles 1 and 2.
    const result = await validate(
      lineUp(
        [
          [a, b],
          [c, d],
          [a, b],
          [e, f],
        ],
        [
          ["x", "y"],
          ["x", "y"],
          ["z", "w"],
          ["u", "v"],
        ]
      )
    );
    expect(result.warnings).toEqual([]);
  });

  it("warns in a women's encounter too", async () => {
    const result = await validate(
      lineUp(
        [
          [a, b],
          [c, d],
          [e, f],
          [e, f],
        ],
        [
          ["x", "y"],
          ["z", "w"],
          ["u", "v"],
          ["v", "u"],
        ],
        SubEventTypeEnum.F
      )
    );
    expect(result.warnings?.[0]?.params).toEqual({ game1: "double3", game2: "double4" });
  });

  it("does not check mixed encounters", async () => {
    const result = await validate(
      lineUp(
        [
          [a, b],
          [a, b],
        ],
        [
          ["x", "y"],
          ["x", "y"],
        ],
        SubEventTypeEnum.MX
      )
    );
    expect(result.warnings).toEqual([]);
  });

  it("checks nothing while the opponent has no line-up, or for incomplete pairs", async () => {
    const own: [Player, Player][] = [
      [a, b],
      [a, b],
    ];
    expect((await validate(lineUp(own, undefined))).warnings).toEqual([]);
    expect((await validate(lineUp(own, [["x"], ["x"]]))).warnings).toEqual([]);
    expect((await validate(lineUp(own, [undefined, undefined]))).warnings).toEqual([]);
  });
});
