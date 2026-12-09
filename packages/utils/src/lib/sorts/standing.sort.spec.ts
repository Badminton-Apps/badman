import { sortStanding } from "./standing.sort";

/**
 * Standings follow C320 art. 61§1 (BAD-70): encounter points, encounters won,
 * then the balance of matches, games and points won and lost. Badman's
 * Standing calls a match a "game" and a game a "set".
 *
 * The sync resets every position to 0 before it sorts (`restartCount()`), so a
 * position of 0 means "not ranked yet" and must not decide the order.
 */
type Row = Parameters<typeof sortStanding>[0] & { name: string };

const row = (name: string, values: Partial<Row> = {}): Row => ({
  name,
  position: 0,
  points: 0,
  won: 0,
  tied: 0,
  lost: 0,
  gamesWon: 0,
  gamesLost: 0,
  setsWon: 0,
  setsLost: 0,
  totalPointsWon: 0,
  totalPointsLost: 0,
  ...values,
});

const order = (rows: Row[]) => [...rows].sort(sortStanding).map((r) => r.name);

describe("sortStanding (C320 art. 61§1, BAD-70)", () => {
  it("ranks by encounter points when every position was reset to 0", () => {
    const rows = [row("C", { points: 4 }), row("A", { points: 10 }), row("B", { points: 7 })];

    expect(order(rows)).toEqual(["A", "B", "C"]);
  });

  it("with equal points, ranks the team with more encounters won first", () => {
    const rows = [row("B", { points: 8, won: 3, tied: 2 }), row("A", { points: 8, won: 4 })];

    expect(order(rows)).toEqual(["A", "B"]);
  });

  it("then ranks by the balance of matches won and lost", () => {
    const rows = [
      row("B", { points: 8, won: 4, gamesWon: 22, gamesLost: 14 }),
      row("A", { points: 8, won: 4, gamesWon: 20, gamesLost: 10 }),
    ];

    expect(order(rows)).toEqual(["A", "B"]);
  });

  it("then ranks by the balance of games, not by the number of games won", () => {
    const rows = [
      row("B", { points: 8, won: 4, gamesWon: 20, gamesLost: 10, setsWon: 45, setsLost: 30 }),
      row("A", { points: 8, won: 4, gamesWon: 20, gamesLost: 10, setsWon: 42, setsLost: 22 }),
    ];

    expect(order(rows)).toEqual(["A", "B"]);
  });

  it("then ranks by the balance of points", () => {
    const shared = { points: 8, won: 4, gamesWon: 20, gamesLost: 10, setsWon: 42, setsLost: 22 };
    const rows = [
      row("B", { ...shared, totalPointsWon: 1300, totalPointsLost: 1150 }),
      row("A", { ...shared, totalPointsWon: 1250, totalPointsLost: 1000 }),
    ];

    expect(order(rows)).toEqual(["A", "B"]);
  });

  it("keeps the stored order when every team already has a position", () => {
    const rows = [
      row("B", { position: 2, points: 10 }),
      row("C", { position: 3, points: 12 }),
      row("A", { position: 1, points: 4 }),
    ];

    expect(order(rows)).toEqual(["A", "B", "C"]);
  });

  it("puts teams without a position after the ranked ones, whatever the input order", () => {
    const a = row("A", { position: 1, points: 4 });
    const b = row("B", { position: 2, points: 10 });
    const c = row("C", { position: null, points: 6 });
    const d = row("D", { position: 0, points: 8 });

    expect(order([a, b, c, d])).toEqual(["A", "B", "D", "C"]);
    expect(order([d, c, b, a])).toEqual(["A", "B", "D", "C"]);
    expect(order([c, a, d, b])).toEqual(["A", "B", "D", "C"]);
  });

  it("treats a missing position like a reset one", () => {
    const rows = [
      row("B", { position: undefined, points: 4 }),
      row("A", { position: null, points: 10 }),
    ];

    expect(order(rows)).toEqual(["A", "B"]);
  });

  it("returns 0 for teams equal on all five criteria", () => {
    const shared = { points: 8, won: 4, gamesWon: 20, gamesLost: 10, setsWon: 42, setsLost: 22 };

    expect(sortStanding(row("A", shared), row("B", shared))).toBe(0);
  });
});
