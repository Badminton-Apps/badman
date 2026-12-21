import {
  baseTeamIndex,
  enrollmentLevels,
  correctedLevelSources,
  keepStoredLevels,
  mergeBaseLevels,
} from "./enrollment-index";
import { SubEventTypeEnum } from "./enums";

const m = (single: number, double: number, mix: number) => ({
  gender: "M" as const,
  single,
  double,
  mix,
});
const f = (single: number, double: number, mix: number) => ({
  gender: "F" as const,
  single,
  double,
  mix,
});

describe("enrollmentLevels (C700 art. 707.3 and 712)", () => {
  it("keeps the levels of a fully ranked player", () => {
    expect(enrollmentLevels({ single: 5, double: 6, mix: 7 })).toEqual({
      single: 5,
      double: 6,
      mix: 7,
    });
  });

  it("gives a player without a ranking level 12 in every discipline (art. 707.3)", () => {
    expect(enrollmentLevels(undefined)).toEqual({ single: 12, double: 12, mix: 12 });
    expect(enrollmentLevels(null)).toEqual({ single: 12, double: 12, mix: 12 });
    expect(enrollmentLevels({ single: null, double: null, mix: null })).toEqual({
      single: 12,
      double: 12,
      mix: 12,
    });
  });

  it("gives a missing discipline the best level plus two (art. 712)", () => {
    expect(enrollmentLevels({ single: 5, double: null, mix: 7 })).toEqual({
      single: 5,
      double: 7,
      mix: 7,
    });
  });

  it("never goes past the lowest level", () => {
    expect(enrollmentLevels({ single: 11, double: null, mix: null })).toEqual({
      single: 11,
      double: 12,
      mix: 12,
    });
  });

  it("uses the ranking system's number of levels", () => {
    expect(enrollmentLevels(undefined, 10)).toEqual({ single: 10, double: 10, mix: 10 });
    expect(enrollmentLevels({ single: 9 }, 10)).toEqual({ single: 9, double: 10, mix: 10 });
  });
});

describe("baseTeamIndex (C320 art. 50§2, 51§3-§4)", () => {
  it("sums single and double of the four base players of a men's or women's team", () => {
    expect(
      baseTeamIndex(SubEventTypeEnum.M, [m(5, 6, 7), m(6, 6, 6), m(7, 8, 9), m(8, 8, 8)])
    ).toBe(54);
    expect(
      baseTeamIndex(SubEventTypeEnum.F, [f(5, 6, 7), f(6, 6, 6), f(7, 8, 9), f(8, 8, 8)])
    ).toBe(54);
  });

  it("sums all three disciplines of two men and two women in a mixed team", () => {
    expect(
      baseTeamIndex(SubEventTypeEnum.MX, [m(5, 6, 7), m(6, 6, 6), f(7, 8, 9), f(8, 8, 8)])
    ).toBe(84);
  });

  // Badminton Vlaanderen (BAD-401, S2-V3): four base players are required and
  // the index is only calculated once four are given. No penalty value.
  it("has no index with fewer than four base players", () => {
    expect(baseTeamIndex(SubEventTypeEnum.F, [f(5, 6, 7), f(6, 6, 6), f(7, 8, 9)])).toBeNull();
    expect(baseTeamIndex(SubEventTypeEnum.M, [])).toBeNull();
  });

  it("has no index for a mixed team without two men and two women", () => {
    expect(
      baseTeamIndex(SubEventTypeEnum.MX, [m(5, 6, 7), m(6, 6, 6), m(7, 8, 9), f(8, 8, 8)])
    ).toBeNull();
  });

  it("uses the strongest four when more base players are given", () => {
    expect(
      baseTeamIndex(SubEventTypeEnum.M, [
        m(12, 12, 12),
        m(5, 6, 7),
        m(6, 6, 6),
        m(7, 8, 9),
        m(8, 8, 8),
      ])
    ).toBe(54);
  });

  it("does not reorder the players it is given", () => {
    const players = [m(8, 8, 8), m(5, 6, 7), m(7, 8, 9), m(6, 6, 6)];
    baseTeamIndex(SubEventTypeEnum.M, players);
    expect(players.map((p) => p.single)).toEqual([8, 5, 7, 6]);
  });
});

describe("keepStoredLevels (BAD-401)", () => {
  const enrollment = { single: 7, double: 5, mix: 7 };
  const ranking = { single: "ranking", double: "ranking", mix: "ranking" } as const;

  it("keeps a correction and refreshes the levels from the ranking, per discipline", () => {
    expect(
      keepStoredLevels(
        {
          single: 6,
          double: 9,
          mix: 9,
          levelSource: { single: "correction", double: "ranking", mix: "ranking" },
        },
        enrollment
      )
    ).toEqual({
      single: 6,
      double: 5,
      mix: 7,
      levelSource: { single: "correction", double: "ranking", mix: "ranking" },
    });
  });

  it("keeps levels stored without a source (before BAD-401)", () => {
    expect(keepStoredLevels({ single: 6, double: 5, mix: 5 }, enrollment)).toEqual({
      single: 6,
      double: 5,
      mix: 5,
      levelSource: {},
    });
  });

  it("refreshes levels that came from the ranking", () => {
    // Stored at enrollment before the May evaluation was synced.
    expect(
      keepStoredLevels({ single: 8, double: 8, mix: 8, levelSource: ranking }, enrollment)
    ).toEqual({ ...enrollment, levelSource: ranking });
  });

  it("takes the enrollment level for a missing level, -1 or a level beyond the lowest", () => {
    expect(
      keepStoredLevels(
        { single: -1, double: null, mix: 14, levelSource: { single: "correction" } },
        enrollment
      )
    ).toEqual({ ...enrollment, levelSource: ranking });
    expect(keepStoredLevels(undefined, enrollment)).toEqual({
      ...enrollment,
      levelSource: ranking,
    });
  });
});

describe("correctedLevelSources (BAD-401)", () => {
  const stored = {
    single: 7,
    double: 5,
    mix: 7,
    levelSource: { single: "ranking", double: "ranking", mix: "ranking" },
  } as const;

  it("marks only the levels that changed as a correction", () => {
    expect(correctedLevelSources(stored, { single: 6, double: 5, mix: 7 })).toEqual({
      single: "correction",
      double: "ranking",
      mix: "ranking",
    });
  });

  it("marks nothing when the levels are saved unchanged", () => {
    expect(correctedLevelSources(stored, { single: 7, double: 5, mix: 7 })).toEqual(
      stored.levelSource
    );
  });
});

describe("mergeBaseLevels (BAD-401)", () => {
  const levels = (l: number, gender?: "M" | "F") => ({ single: l, double: l, mix: l, gender });

  it("fills the players from the ranking and keeps a correction in the index", () => {
    const { players, teamIndex } = mergeBaseLevels(
      SubEventTypeEnum.M,
      [
        {
          id: "p1",
          single: 6,
          double: 6,
          mix: 6,
          levelSource: { single: "correction", double: "correction", mix: "correction" } as const,
        },
        { id: "p2" },
        { id: "p3", single: -1, double: -1, mix: -1 },
        {
          id: "p4",
          single: 9,
          double: 9,
          mix: 9,
          levelSource: { single: "ranking", double: "ranking", mix: "ranking" } as const,
        },
      ],
      new Map(["p1", "p2", "p3", "p4"].map((id) => [id, levels(8)]))
    );
    expect(players.map((p) => [p.id, p.single, p.levelSource?.single])).toEqual([
      ["p1", 6, "correction"],
      ["p2", 8, "ranking"],
      ["p3", 8, "ranking"],
      ["p4", 8, "ranking"],
    ]);
    // (6+6) + 3 × (8+8)
    expect(teamIndex).toBe(60);
  });

  it("takes the gender from the enrollment levels when none is stored", () => {
    const { players, teamIndex } = mergeBaseLevels(
      SubEventTypeEnum.MX,
      [{ id: "m1" }, { id: "m2" }, { id: "f1" }, { id: "f2" }],
      new Map([
        ["m1", levels(5, "M")],
        ["m2", levels(5, "M")],
        ["f1", levels(6, "F")],
        ["f2", levels(6, "F")],
      ])
    );
    expect(players.map((p) => p.gender)).toEqual(["M", "M", "F", "F"]);
    expect(teamIndex).toBe(66);
  });

  it("leaves an unresolved player alone and has no index without four players", () => {
    const { players, teamIndex } = mergeBaseLevels(
      SubEventTypeEnum.M,
      [{ id: "p1" }, { single: 4, double: 4, mix: 4 }],
      new Map([["p1", levels(8)]])
    );
    expect(players[1]).toEqual({ single: 4, double: 4, mix: 4 });
    expect(teamIndex).toBeNull();
  });
});
