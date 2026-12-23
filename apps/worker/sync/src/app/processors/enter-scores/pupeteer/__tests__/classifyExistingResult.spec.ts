import { SubEventTypeEnum } from "@badman/utils";
import { classifyExistingResult } from "../classifyExistingResult";
import { ExistingMatchRow } from "../readExistingResult";

const HEADERS = {
  [SubEventTypeEnum.M]: ["HD1", "HD2", "HD3", "HD4", "HE1", "HE2", "HE3", "HE4"],
  [SubEventTypeEnum.F]: ["DD1", "DD2", "DD3", "DD4", "DE1", "DE2", "DE3", "DE4"],
  [SubEventTypeEnum.MX]: ["HD", "DD", "HE1", "DE1", "HE2", "DE2", "GD1", "GD2"],
} as const;

type Sets = [number | null, number | null][];

const label = (memberId: string) => `Player ${memberId} (${memberId})`;

function makePlayer(memberId: string | null, team: number, player: number) {
  return { memberId, fullName: `P ${memberId}`, GamePlayerMembership: { team, player } };
}

/** A Badman game; doubles for orders 1-4 unless players are given. */
function makeGame(
  order: number | null,
  options: {
    team1?: (string | null)[];
    team2?: (string | null)[];
    sets?: Sets;
    winner?: number | null;
  } = {}
) {
  const doubles = order != null && order <= 4;
  const team1 = options.team1 ?? (doubles ? [`${order}1`, `${order}2`] : [`${order}1`]);
  const team2 = options.team2 ?? (doubles ? [`${order}3`, `${order}4`] : [`${order}3`]);
  const sets: Sets = options.sets ?? [
    [21, 15],
    [21, 17],
  ];
  const [s1 = [null, null], s2 = [null, null], s3 = [null, null]] = sets;
  return {
    id: `g${order}`,
    order,
    visualCode: null,
    winner: options.winner === undefined ? 1 : options.winner,
    set1Team1: s1[0],
    set1Team2: s1[1],
    set2Team1: s2[0],
    set2Team2: s2[1],
    set3Team1: s3[0],
    set3Team2: s3[1],
    players: [
      ...team1.map((id, i) => makePlayer(id, 1, i + 1)),
      ...team2.map((id, i) => makePlayer(id, 2, i + 1)),
    ],
  } as any;
}

function emptyRow(header: string): ExistingMatchRow {
  return {
    matchId: `m${header}`,
    header,
    players: ["0", "0", "0", "0"],
    playerLabels: ["", "", "", ""],
    sets: ["", "", ""],
    winner: "0",
  };
}

/** The row toernooi.nl shows after Badman entered this game on it. */
function rowFor(header: string, game: ReturnType<typeof makeGame>): ExistingMatchRow {
  const side = (team: number) =>
    game.players
      .filter((p: any) => p.GamePlayerMembership.team === team)
      .map((p: any) => p.memberId as string);
  const [a1, a2] = side(1);
  const [b1, b2] = side(2);
  const pick = (id?: string) => (id ? { value: `v${id}`, label: label(id) } : null);
  const slots = [pick(a1), pick(a2), pick(b1), pick(b2)];
  const set = (t1: number | null, t2: number | null) =>
    t1 == null || t2 == null || (t1 === 0 && t2 === 0) ? "" : `${t1}-${t2}`;
  return {
    matchId: `m${header}`,
    header,
    players: slots.map((s) => s?.value ?? "0"),
    playerLabels: slots.map((s) => s?.label ?? ""),
    sets: [
      set(game.set1Team1, game.set1Team2),
      set(game.set2Team1, game.set2Team2),
      set(game.set3Team1, game.set3Team2),
    ],
    winner: String(game.winner ?? 0),
  };
}

/** A full form for the team type; rows listed in `filled` hold the given game. */
function makeForm(
  teamType: keyof typeof HEADERS,
  filled: Record<string, ReturnType<typeof makeGame>>
): ExistingMatchRow[] {
  return HEADERS[teamType].map((header) =>
    filled[header] ? rowFor(header, filled[header]) : emptyRow(header)
  );
}

function allGames() {
  return [1, 2, 3, 4, 5, 6, 7, 8].map((order) => makeGame(order));
}

describe("classifyExistingResult", () => {
  const M = SubEventTypeEnum.M;

  it("is empty when no row is filled and no team result is shown", () => {
    const result = classifyExistingResult(makeForm(M, {}), null, allGames(), M);

    expect(result).toEqual({ kind: "empty" });
  });

  it("is team_result_only when only a team result is shown", () => {
    const result = classifyExistingResult(makeForm(M, {}), "BARET BC on Tue", allGames(), M);

    expect(result).toEqual({ kind: "team_result_only" });
  });

  it("matches with one missing game when the other rows equal Badman row by row", () => {
    const games = allGames();
    const filled = Object.fromEntries(games.slice(0, 7).map((g, i) => [HEADERS[M][i], g]));

    const result = classifyExistingResult(makeForm(M, filled), "Club on Fri", games, M);

    expect(result.kind).toBe("matches_badman");
    if (result.kind !== "matches_badman") return;
    expect(result.missing).toEqual([games[7]]);
    expect(result.present.map(({ game, row }) => [game.order, row.header, row.matchId])).toEqual(
      games.slice(0, 7).map((g, i) => [g.order, HEADERS[M][i], `m${HEADERS[M][i]}`])
    );
  });

  it("matches with nothing missing when every played game is on its own row", () => {
    const games = allGames();
    const filled = Object.fromEntries(games.map((g, i) => [HEADERS[M][i], g]));

    const result = classifyExistingResult(makeForm(M, filled), null, games, M);

    expect(result.kind).toBe("matches_badman");
    if (result.kind !== "matches_badman") return;
    expect(result.missing).toEqual([]);
    expect(result.present).toHaveLength(8);
  });

  it("does not count unplayed Badman games as missing", () => {
    const games = [makeGame(1), makeGame(5)];
    const result = classifyExistingResult(makeForm(M, { HD1: games[0] }), null, games, M);

    expect(result).toMatchObject({ kind: "matches_badman", missing: [games[1]] });
  });

  it("lists a played game without order as missing, so entering it fails instead of being skipped", () => {
    const orderless = makeGame(null, { team1: ["x"], team2: ["y"] });
    const games = [makeGame(1), orderless];

    const result = classifyExistingResult(makeForm(M, { HD1: games[0] }), null, games, M);

    expect(result).toMatchObject({ kind: "matches_badman", missing: [orderless] });
  });

  describe("conflict", () => {
    function expectConflict(
      rows: ExistingMatchRow[],
      games: unknown[],
      header: string,
      teamType: SubEventTypeEnum = M
    ) {
      const result = classifyExistingResult(rows, null, games as any[], teamType);
      expect(result.kind).toBe("conflict");
      if (result.kind !== "conflict") return;
      expect(result.conflict.header).toBe(header);
      expect(result.reason).toEqual(expect.any(String));
    }

    it("when a set score differs", () => {
      const game = makeGame(1);
      const row = { ...rowFor("HD1", game), sets: ["21-15", "21-18", ""] };

      expectConflict([row, ...makeForm(M, {}).slice(1)], [game], "HD1");
    });

    it("when a third set is on the form but not in Badman", () => {
      const game = makeGame(1);
      const row = { ...rowFor("HD1", game), sets: ["21-15", "21-17", "21-5"] };

      expectConflict([row, ...makeForm(M, {}).slice(1)], [game], "HD1");
    });

    it("when a set score on the form cannot be read", () => {
      const game = makeGame(1);
      const row = { ...rowFor("HD1", game), sets: ["21:15", "21-17", ""] };

      expectConflict([row, ...makeForm(M, {}).slice(1)], [game], "HD1");
    });

    it("when one player differs", () => {
      const game = makeGame(2);
      const other = makeGame(2, { team2: ["23", "99"] });

      expectConflict(makeForm(M, { HD2: other }), [game], "HD2");
    });

    it("when a player sits on the other team", () => {
      const game = makeGame(5);
      const swapped = makeGame(5, { team1: ["53"], team2: ["51"] });

      expectConflict(makeForm(M, { HE1: swapped }), [game], "HE1");
    });

    it("when the form has an extra player on a side", () => {
      const game = makeGame(5);
      const extra = makeGame(5, { team1: ["51", "52"] });

      expectConflict(makeForm(M, { HE1: extra }), [game], "HE1");
    });

    it("when a filled row belongs to an unplayed Badman game", () => {
      // Only played games are passed in; Badman's game 3 exists but has no result.
      const played = makeGame(1);

      expectConflict(makeForm(M, { HD3: makeGame(3) }), [played], "HD3");
    });

    it("when a filled row has no Badman game of that order", () => {
      const games = [makeGame(1), makeGame(2)];

      expectConflict(makeForm(M, { HD1: games[0], HE4: makeGame(8) }), games, "HE4");
    });

    it("when Badman's game 4 sits on the third doubles row while row 4 is empty", () => {
      const games = allGames();
      const rows = makeForm(M, {
        HD1: games[0],
        HD2: games[1],
        HD3: games[3],
        HE1: games[4],
        HE2: games[5],
        HE3: games[6],
        HE4: games[7],
      });

      expectConflict(rows, games, "HD3");
    });

    it("when Badman's game 4 sits on the third doubles row and game 3 is unplayed", () => {
      const games = [makeGame(1), makeGame(2), makeGame(4)];

      expectConflict(makeForm(M, { HD1: games[0], HD2: games[1], HD3: games[2] }), games, "HD3");
    });

    it("when a member id on the form only starts with Badman's member id", () => {
      const game = makeGame(5, { team1: ["5012"], team2: ["7001"] });
      const row = rowFor("HE1", game);
      row.playerLabels = [label("50123"), "", label("7001"), ""];

      expectConflict([row], [game], "HE1");
    });

    it("when a selected player's label shows no member id", () => {
      const game = makeGame(5);
      const row = rowFor("HE1", game);
      row.playerLabels = ["Jan Peeters", "", row.playerLabels[2], ""];

      expectConflict([row], [game], "HE1");
    });

    it("when a selected player's label is empty", () => {
      const game = makeGame(5);
      const row = rowFor("HE1", game);
      row.playerLabels = ["", "", row.playerLabels[2], ""];

      expectConflict([row], [game], "HE1");
    });

    it("when one label shows the member ids of both partners", () => {
      const game = makeGame(1);
      const row = rowFor("HD1", game);
      row.playerLabels = [
        "A (11) B (12)",
        "A (11) B (12)",
        row.playerLabels[2],
        row.playerLabels[3],
      ];

      expectConflict([row], [game], "HD1");
    });

    it("when a Badman player of a filled row has no member id", () => {
      const game = makeGame(5, { team1: [null] });
      const row = rowFor("HE1", makeGame(5));

      expectConflict([row], [game], "HE1");
    });

    it("when the row has players but no sets and the Badman game has sets", () => {
      const game = makeGame(6);
      const row = { ...rowFor("HE2", game), sets: ["", "", ""], winner: "0" };

      expectConflict([row], [game], "HE2");
    });

    it("when the row has sets and the Badman game has none", () => {
      const game = makeGame(6, { sets: [], winner: 4 });
      const row = { ...rowFor("HE2", game), sets: ["21-0", "", ""] };

      expectConflict([row], [game], "HE2");
    });

    it("when a walkover winner differs", () => {
      const game = makeGame(7, { sets: [], winner: 4 });
      const row = { ...rowFor("HE3", game), winner: "5" };

      expectConflict([row], [game], "HE3");
    });

    it("when a Badman set is only half filled", () => {
      const game = makeGame(7, {
        sets: [
          [21, 10],
          [21, null],
        ],
      });
      const row = { ...rowFor("HE3", game), sets: ["21-10", "", ""] };

      expectConflict([row], [game], "HE3");
    });

    it("when two played Badman games have the order of the filled row", () => {
      const games = [makeGame(1), makeGame(1)];

      expectConflict(makeForm(M, { HD1: games[0] }), games, "HD1");
    });

    it("when the header of a filled row appears twice on the form", () => {
      const game = makeGame(1);
      const rows = [rowFor("HD1", game), { ...emptyRow("HD1"), matchId: "other" }];

      expectConflict(rows, [game], "HD1");
    });

    it.each([
      ["unknown", undefined],
      ["without form rows", SubEventTypeEnum.NATIONAL],
    ])("when the team type is %s", (_, teamType) => {
      const game = makeGame(1);

      const result = classifyExistingResult([rowFor("HD1", game)], null, [game], teamType);

      expect(result).toMatchObject({ kind: "conflict", conflict: { header: "HD1" } });
    });

    it("even when a team result is shown as well", () => {
      const game = makeGame(1);
      const row = { ...rowFor("HD1", game), sets: ["21-15", "", ""] };

      const result = classifyExistingResult([row], "Club on Fri", [game], M);

      expect(result.kind).toBe("conflict");
    });
  });

  describe("equality", () => {
    function expectMatch(rows: ExistingMatchRow[], games: unknown[], teamType = M) {
      const result = classifyExistingResult(rows, null, games as any[], teamType);
      expect(result).toMatchObject({ kind: "matches_badman" });
    }

    it("ignores the order of the players within a pair", () => {
      const game = makeGame(3);
      const row = rowFor("HD3", game);
      row.playerLabels = [
        row.playerLabels[1],
        row.playerLabels[0],
        row.playerLabels[3],
        row.playerLabels[2],
      ];

      expectMatch([row], [game]);
    });

    it("accepts set scores written with spaces around the dash", () => {
      const game = makeGame(3);
      const row = { ...rowFor("HD3", game), sets: [" 21 - 15", "21-17", ""] };

      expectMatch([row], [game]);
    });

    it("treats a 0-0 set in Badman as empty", () => {
      const game = makeGame(3, {
        sets: [
          [21, 15],
          [21, 17],
          [0, 0],
        ],
      });

      expectMatch([rowFor("HD3", game)], [game]);
    });

    it("ignores the winner field when set scores are present", () => {
      const game = makeGame(3);
      const row = { ...rowFor("HD3", game), winner: "0" };

      expectMatch([row], [game]);
    });

    it("compares the winner of a walkover without set scores", () => {
      const game = makeGame(7, { sets: [], winner: 4 });

      expectMatch([rowFor("HE3", game)], [game]);
    });

    it("accepts the alternative form value the push writes for a walkover winner", () => {
      const game = makeGame(7, { sets: [], winner: 4 });
      const row = { ...rowFor("HE3", game), winner: "110" };

      expectMatch([row], [game]);
    });

    it("finds a member id between other text in the label", () => {
      const game = makeGame(5, { team1: ["50012345"], team2: ["30000001"] });
      const row = rowFor("HE1", game);
      row.playerLabels = ["Peeters, Jan - 50012345 - BC Club", "", "Wouters Ann (30000001)", ""];

      expectMatch([row], [game]);
    });
  });

  describe("team types", () => {
    it("reads women's rows (F)", () => {
      const F = SubEventTypeEnum.F;
      const games = allGames();
      const rows = makeForm(F, { DD1: games[0], DE4: games[7] });

      const result = classifyExistingResult(rows, null, games, F);

      expect(result.kind).toBe("matches_badman");
      if (result.kind !== "matches_badman") return;
      expect(result.present.map((p) => p.row.header)).toEqual(["DD1", "DE4"]);
      expect(result.missing.map((g) => g.order)).toEqual([2, 3, 4, 5, 6, 7]);
    });

    it("reads mixed rows (MX)", () => {
      const MX = SubEventTypeEnum.MX;
      const games = [1, 2, 3, 4, 5, 6, 7, 8].map((order) =>
        makeGame(order, order === 7 || order === 8 ? { team1: ["m", "w"], team2: ["x", "y"] } : {})
      );
      const rows = makeForm(MX, { HD: games[0], DD: games[1], GD1: games[6] });

      const result = classifyExistingResult(rows, null, games, MX);

      expect(result.kind).toBe("matches_badman");
      if (result.kind !== "matches_badman") return;
      expect(result.present.map((p) => p.row.header)).toEqual(["HD", "DD", "GD1"]);
    });

    it("rejects a mixed game on the row of another order (MX)", () => {
      const MX = SubEventTypeEnum.MX;
      const games = [makeGame(3), makeGame(5)];

      const result = classifyExistingResult(makeForm(MX, { HE1: games[1] }), null, games, MX);

      expect(result).toMatchObject({ kind: "conflict", conflict: { header: "HE1" } });
    });
  });

  it("is a pure function of its input", () => {
    const games = allGames();
    const rows = makeForm(M, { HD1: games[0] });
    const snapshot = JSON.stringify({ rows, games });

    classifyExistingResult(rows, null, games, M);

    expect(JSON.stringify({ rows, games })).toBe(snapshot);
  });
});
