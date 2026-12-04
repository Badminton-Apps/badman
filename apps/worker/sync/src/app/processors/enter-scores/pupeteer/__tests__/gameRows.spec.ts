import { SubEventTypeEnum } from "@badman/utils";
import { headerForGameOrder, isPlayedGame, playedGames, validatePlayedGames } from "../gameRows";

function makeGame(overrides: Record<string, unknown> = {}) {
  return {
    order: 1,
    winner: 1,
    set1Team1: 21,
    set1Team2: 10,
    set2Team1: null,
    set2Team2: null,
    set3Team1: null,
    set3Team2: null,
    players: [
      { memberId: "1", fullName: "A", GamePlayerMembership: { team: 1, player: 1 } },
      { memberId: "2", fullName: "B", GamePlayerMembership: { team: 2, player: 1 } },
    ],
    ...overrides,
  } as any;
}

describe("headerForGameOrder", () => {
  it.each([
    [SubEventTypeEnum.M, ["HD1", "HD2", "HD3", "HD4", "HE1", "HE2", "HE3", "HE4"]],
    [SubEventTypeEnum.F, ["DD1", "DD2", "DD3", "DD4", "DE1", "DE2", "DE3", "DE4"]],
    [SubEventTypeEnum.MX, ["HD", "DD", "HE1", "DE1", "HE2", "DE2", "GD1", "GD2"]],
  ])("maps order 1-8 to the form header for %s", (teamType, headers) => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((o) => headerForGameOrder(teamType, o))).toEqual(headers);
  });

  it("is null for an order outside 1-8, a non-integer order and an unmapped team type", () => {
    expect(headerForGameOrder(SubEventTypeEnum.M, 0)).toBeNull();
    expect(headerForGameOrder(SubEventTypeEnum.M, 9)).toBeNull();
    expect(headerForGameOrder(SubEventTypeEnum.M, 1.5)).toBeNull();
    expect(headerForGameOrder(SubEventTypeEnum.NATIONAL, 1)).toBeNull();
  });
});

describe("isPlayedGame", () => {
  it("is true with a winner", () => {
    expect(isPlayedGame(makeGame({ winner: 2, set1Team1: null, set1Team2: null }))).toBe(true);
  });

  it("is true with a set that has both scores", () => {
    expect(isPlayedGame(makeGame({ winner: 0 }))).toBe(true);
    expect(
      isPlayedGame(
        makeGame({ winner: null, set1Team1: null, set1Team2: null, set3Team1: 21, set3Team2: 0 })
      )
    ).toBe(true);
  });

  it("is false for 0-0 sets, nulls and a missing winner", () => {
    expect(isPlayedGame(makeGame({ winner: 0, set1Team1: 0, set1Team2: 0 }))).toBe(false);
    expect(isPlayedGame(makeGame({ winner: null, set1Team1: null, set1Team2: null }))).toBe(false);
    expect(isPlayedGame(makeGame({ winner: undefined, set1Team1: 5, set1Team2: null }))).toBe(
      false
    );
  });
});

describe("playedGames", () => {
  it("returns the played games sorted by order", () => {
    const g3 = makeGame({ order: 3 });
    const g1 = makeGame({ order: 1 });
    const unplayed = makeGame({ order: 2, winner: 0, set1Team1: 0, set1Team2: 0 });

    expect(playedGames({ games: [g3, unplayed, g1] } as any)).toEqual([g1, g3]);
  });

  it("copes with an encounter without games", () => {
    expect(playedGames({} as any)).toEqual([]);
  });
});

describe("validatePlayedGames", () => {
  it("returns no problems for valid games", () => {
    expect(
      validatePlayedGames([makeGame({ order: 1 }), makeGame({ order: 8 })], SubEventTypeEnum.M)
    ).toEqual([]);
  });

  it("names a duplicate order", () => {
    const problems = validatePlayedGames(
      [makeGame({ order: 2 }), makeGame({ order: 2 })],
      SubEventTypeEnum.M
    );

    expect(problems).toEqual([{ order: 2, header: "HD2", cause: "duplicate game order 2" }]);
  });

  it("names a missing order", () => {
    const problems = validatePlayedGames([makeGame({ order: null })], SubEventTypeEnum.M);

    expect(problems).toEqual([{ order: null, header: null, cause: "game without order" }]);
  });

  it("names an order outside 1-8", () => {
    const problems = validatePlayedGames([makeGame({ order: 9 })], SubEventTypeEnum.M);

    expect(problems).toEqual([
      { order: 9, header: null, cause: "no form row for order 9 and team type M" },
    ]);
  });

  it("names a player without memberId", () => {
    const problems = validatePlayedGames(
      [makeGame({ order: 4, players: [{ memberId: null, fullName: "Jane Doe" }] })],
      SubEventTypeEnum.M
    );

    expect(problems).toEqual([
      { order: 4, header: "HD4", cause: "player Jane Doe has no memberId" },
    ]);
  });

  it.each([1, 2])("names a played game without any player on team %s", (team) => {
    const other = team === 1 ? 2 : 1;
    const problems = validatePlayedGames(
      [
        makeGame({
          order: 5,
          players: [
            { memberId: "9", fullName: "C", GamePlayerMembership: { team: other, player: 1 } },
          ],
        }),
      ],
      SubEventTypeEnum.M
    );

    expect(problems).toEqual([
      { order: 5, header: "HE1", cause: `game has no players on team ${team}` },
    ]);
  });

  it("names a played game without players at all", () => {
    const problems = validatePlayedGames([makeGame({ order: 1, players: [] })], SubEventTypeEnum.M);

    expect(problems).toEqual([{ order: 1, header: "HD1", cause: "game has no players on team 1" }]);
  });

  it("accepts a walkover outcome with no players on the absent side", () => {
    const problems = validatePlayedGames(
      [
        makeGame({
          order: 5,
          winner: 4,
          players: [{ memberId: "9", fullName: "C", GamePlayerMembership: { team: 1, player: 1 } }],
        }),
      ],
      SubEventTypeEnum.M
    );

    expect(problems).toEqual([]);
  });

  it("names a team type without row mapping", () => {
    const problems = validatePlayedGames([makeGame({ order: 1 })], SubEventTypeEnum.NATIONAL);

    expect(problems).toEqual([
      { order: 1, header: null, cause: "no form rows for team type NATIONAL" },
    ]);
  });
});
