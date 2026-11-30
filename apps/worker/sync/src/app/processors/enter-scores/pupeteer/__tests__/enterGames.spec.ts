import { SubEventTypeEnum } from "@badman/utils";
import { EnterScoresErrorCode } from "../../enter-scores.errors";
import { enterGames } from "../enterGames";
import { enterScores } from "../enterScores";
import { enterWinner } from "../enterWinner";
import { selectPlayer } from "../selectPlayer";

jest.mock("../selectPlayer", () => ({ selectPlayer: jest.fn() }));
jest.mock("../enterScores", () => ({ enterScores: jest.fn() }));
jest.mock("../enterWinner", () => ({ enterWinner: jest.fn() }));
jest.mock("../fixMixedDoublesPlayerOrder", () => ({
  fixMixedDoublesPlayerOrder: jest.fn(),
}));

const HEADERS_M = ["HD1", "HD2", "HD3", "HD4", "HE1", "HE2", "HE3", "HE4"];

/** Fake form: one row per header, select values kept in memory. */
function makeForm(options: { headers?: string[]; filled?: Record<string, string> } = {}) {
  const headers = options.headers ?? HEADERS_M;
  const values: Record<string, string> = { ...options.filled };
  const matchIdOf = (header: string) => `m${header}`;

  const page = {
    $$eval: jest.fn(async (_selector: string, _fn: unknown, header: string) => ({
      results: headers.includes(header) ? [{ matchId: matchIdOf(header), rowIndex: 1 }] : [],
      allHeaders: headers,
    })),
    $: jest.fn(async (selector: string) => ({ id: selector.slice(1) })),
    evaluate: jest.fn(async (_fn: unknown, el: { id: string }) => values[el.id] ?? "0"),
  };

  (selectPlayer as jest.Mock).mockImplementation(
    async (_p: unknown, memberId: string, position: string, matchId: string) => {
      values[`match_${matchId}_${position}`] = memberId;
    }
  );
  return { page, values, matchIdOf };
}

function makePlayer(memberId: string | null, team: number, player: number, name = "Pl") {
  return {
    id: `p-${memberId}`,
    memberId,
    fullName: `${name} ${memberId}`,
    GamePlayerMembership: { team, player },
  };
}

function makeGame(order: number | null, overrides: Record<string, unknown> = {}) {
  return {
    id: `g${order}`,
    order,
    visualCode: null,
    winner: 1,
    set1Team1: 21,
    set1Team2: 10,
    set2Team1: 21,
    set2Team2: 12,
    set3Team1: null,
    set3Team2: null,
    players: [
      makePlayer(`a${order}`, 1, 1),
      makePlayer(`a${order}b`, 1, 2),
      makePlayer(`b${order}`, 2, 1),
      makePlayer(`b${order}b`, 2, 2),
    ],
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as any;
}

function makeEncounter(games: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    id: "enc-1",
    visualCode: "43",
    home: { id: "home", type: SubEventTypeEnum.M },
    away: { id: "away", type: SubEventTypeEnum.M },
    games,
    assemblies: [],
    ...overrides,
  } as any;
}

const transaction = {} as any;

describe("enterGames", () => {
  beforeEach(() => jest.clearAllMocks());

  it("enters every played game on the row of its order and returns them", async () => {
    const { page, values } = makeForm();
    const g3 = makeGame(3);
    const g1 = makeGame(1);

    const entered = await enterGames(
      { page: page as any },
      {
        encounter: makeEncounter([g3, g1]),
        transaction,
      }
    );

    expect(entered).toEqual([g1, g3]);
    expect(g1.visualCode).toBe("mHD1");
    expect(g3.visualCode).toBe("mHD3");
    expect(values["match_mHD3_t1p1"]).toBe("a3");
    expect(values["match_mHD1_t2p2"]).toBe("b1b");
    expect(g1.save).toHaveBeenCalledWith({ transaction });
    expect(enterScores).toHaveBeenCalledWith({ page }, 1, "21-10", "mHD1", undefined);
    expect(enterScores).toHaveBeenCalledWith({ page }, 2, "21-12", "mHD1", undefined);
    expect(enterScores).toHaveBeenCalledTimes(4);
  });

  it("does not look at assemblies: players that differ from them are still entered", async () => {
    const { page, values } = makeForm();
    const game = makeGame(3);
    const encounter = makeEncounter([game], {
      assemblies: [{ teamId: "home", assembly: { double3: ["x", "y"] } }],
    });

    await enterGames({ page: page as any }, { encounter, transaction });

    expect(values["match_mHD3_t1p1"]).toBe("a3");
  });

  it("enters a game whose players are not in the encounter's assemblies when none exist", async () => {
    const { page, values } = makeForm();
    const game = makeGame(5, { players: [makePlayer("s1", 1, 1), makePlayer("s2", 2, 1)] });

    await enterGames({ page: page as any }, { encounter: makeEncounter([game]), transaction });

    expect(values["match_mHE1_t1p1"]).toBe("s1");
    expect(values["match_mHE1_t2p1"]).toBe("s2");
  });

  it("enters a doubles pair saved under another position", async () => {
    const { page, values } = makeForm();
    const game = makeGame(2, {
      players: [
        makePlayer("p4", 1, 1),
        makePlayer("p3", 1, 2),
        makePlayer("p8", 2, 1),
        makePlayer("p7", 2, 2),
      ],
    });

    await enterGames({ page: page as any }, { encounter: makeEncounter([game]), transaction });

    expect(values["match_mHD2_t1p1"]).toBe("p4");
    expect(values["match_mHD2_t2p2"]).toBe("p7");
  });

  it("enters a walkover winner above 2", async () => {
    const { page } = makeForm();
    const game = makeGame(1, {
      winner: 3,
      set1Team1: null,
      set1Team2: null,
      set2Team1: null,
      set2Team2: null,
    });

    await enterGames({ page: page as any }, { encounter: makeEncounter([game]), transaction });

    expect(enterWinner).toHaveBeenCalledWith({ page }, "mHD1", 3, undefined);
  });

  it("skips unplayed games without error", async () => {
    const { page, values } = makeForm();
    const unplayed = makeGame(2, {
      winner: 0,
      set1Team1: 0,
      set1Team2: 0,
      set2Team1: null,
      set2Team2: null,
    });
    const played = makeGame(1);

    const entered = await enterGames(
      { page: page as any },
      {
        encounter: makeEncounter([unplayed, played]),
        transaction,
      }
    );

    expect(entered).toEqual([played]);
    expect(unplayed.save).not.toHaveBeenCalled();
    expect(values["match_mHD2_t1p1"]).toBeUndefined();
  });

  describe("completing an existing result", () => {
    it("enters only the given games, each on its own empty row, and leaves other rows alone", async () => {
      const g1 = makeGame(1);
      const g2 = makeGame(2);
      const g6 = makeGame(6, { players: [makePlayer("s1", 1, 1), makePlayer("s2", 2, 1)] });
      const { page, values } = makeForm({ filled: { match_mHD1_t1p1: "already" } });

      const entered = await enterGames(
        { page: page as any },
        { encounter: makeEncounter([g1, g2, g6]), transaction, games: [g6, g2] }
      );

      expect(entered).toEqual([g2, g6]);
      expect(values["match_mHD1_t1p1"]).toBe("already");
      expect(values["match_mHD2_t1p1"]).toBe("a2");
      expect(values["match_mHE2_t1p1"]).toBe("s1");
      expect(g1.save).not.toHaveBeenCalled();
      expect(g1.visualCode).toBeNull();
      expect(selectPlayer).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        "mHD1",
        expect.anything()
      );
    });

    it("fails without typing when the own row of a given game is not empty", async () => {
      const { page } = makeForm({ filled: { match_mHD2_t2p1: "someone" } });

      await expect(
        enterGames(
          { page: page as any },
          {
            encounter: makeEncounter([makeGame(1), makeGame(2)]),
            transaction,
            games: [makeGame(1), makeGame(2)],
          }
        )
      ).rejects.toMatchObject({
        code: EnterScoresErrorCode.ENTER_GAMES,
        message: expect.stringContaining("row HD2 is not empty"),
      });
      expect(selectPlayer).not.toHaveBeenCalled();
    });

    it("validates the given games before touching the form", async () => {
      const { page } = makeForm();
      const bad = makeGame(3, { players: [makePlayer("x", 1, 1)] });

      await expect(
        enterGames(
          { page: page as any },
          { encounter: makeEncounter([makeGame(1), bad]), transaction, games: [bad] }
        )
      ).rejects.toMatchObject({
        code: EnterScoresErrorCode.GAME_NOT_ENTERED,
        message: expect.stringContaining("game has no players on team 2"),
      });
      expect(page.$$eval).not.toHaveBeenCalled();
    });

    it("never enters an unplayed game even when it is given", async () => {
      const { page, values } = makeForm();
      const unplayed = makeGame(4, {
        winner: 0,
        set1Team1: null,
        set1Team2: null,
        set2Team1: null,
        set2Team2: null,
      });

      const entered = await enterGames(
        { page: page as any },
        { encounter: makeEncounter([unplayed]), transaction, games: [unplayed] }
      );

      expect(entered).toEqual([]);
      expect(values["match_mHD4_t1p1"]).toBeUndefined();
    });
  });

  describe("games that cannot be entered", () => {
    async function failure(encounter: unknown, page: unknown) {
      return enterGames({ page: page as any }, { encounter: encounter as any, transaction }).then(
        () => {
          throw new Error("expected enterGames to throw");
        },
        (e: any) => e
      );
    }

    it("names the game and the row when the header is not on the form", async () => {
      const { page } = makeForm({ headers: HEADERS_M.filter((h) => h !== "HD3") });

      const error = await failure(makeEncounter([makeGame(1), makeGame(3)]), page);

      // The form may not have finished loading, so this stays retryable.
      expect(error.code).toBe(EnterScoresErrorCode.ENTER_GAMES);
      expect(error.message).toBe(
        "[ENTER_GAMES] Game 3 (HD3) of encounter 43 could not be entered: row HD3 not found on the form"
      );
    });

    it("fails when the target row is not empty", async () => {
      const { page } = makeForm({ filled: { match_mHD1_t1p1: "someone" } });

      const error = await failure(makeEncounter([makeGame(1)]), page);

      // The form may still be clearing, so this stays retryable.
      expect(error.code).toBe(EnterScoresErrorCode.ENTER_GAMES);
      expect(error.message).toContain("Game 1 (HD1)");
      expect(error.message).toContain("row HD1 is not empty");
    });

    it("fails for a player without memberId, before anything is typed", async () => {
      const { page } = makeForm();
      const bad = makeGame(2, {
        players: [makePlayer(null, 1, 1, "Jane"), makePlayer("x", 2, 1)],
      });

      const error = await failure(makeEncounter([makeGame(1), bad]), page);

      expect(error.code).toBe(EnterScoresErrorCode.GAME_NOT_ENTERED);
      expect(error.message).toContain("Game 2 (HD2)");
      expect(error.message).toContain("player Jane null has no memberId");
      expect(selectPlayer).not.toHaveBeenCalled();
      expect(page.$$eval).not.toHaveBeenCalled();
    });

    it("fails for a duplicate order", async () => {
      const { page } = makeForm();

      const error = await failure(makeEncounter([makeGame(2), makeGame(2)]), page);

      expect(error.code).toBe(EnterScoresErrorCode.GAME_NOT_ENTERED);
      expect(error.message).toContain("duplicate game order 2");
      expect(selectPlayer).not.toHaveBeenCalled();
    });

    it("fails for a team type without form rows", async () => {
      const { page } = makeForm();
      const encounter = makeEncounter([makeGame(1)], {
        home: { id: "home", type: SubEventTypeEnum.NATIONAL },
      });

      const error = await failure(encounter, page);

      expect(error.code).toBe(EnterScoresErrorCode.GAME_NOT_ENTERED);
      expect(error.message).toContain("no form rows for team type NATIONAL");
    });

    it("types nothing when a later row is missing", async () => {
      const { page } = makeForm({ headers: ["HD1"] });

      await failure(makeEncounter([makeGame(1), makeGame(2)]), page);

      expect(selectPlayer).not.toHaveBeenCalled();
      expect(enterScores).not.toHaveBeenCalled();
    });

    it("fails when a refill still leaves a player empty", async () => {
      jest.useFakeTimers();
      try {
        const { page } = makeForm();
        // The form drops the selection of one player after it was made.
        (selectPlayer as jest.Mock).mockImplementation(async () => undefined);

        const pending = failure(makeEncounter([makeGame(1)]), page);
        await jest.runAllTimersAsync();
        const error = await pending;

        expect(error.code).toBe(EnterScoresErrorCode.ENTER_GAMES);
        expect(error.message).toContain("Game 1 (HD1)");
        expect(error.message).toContain("could not be selected");
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
