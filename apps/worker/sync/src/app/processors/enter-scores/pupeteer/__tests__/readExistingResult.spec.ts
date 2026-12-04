import { EnterScoresErrorCode } from "../../enter-scores.errors";
import { ExistingMatchRow, readExistingResult } from "../readExistingResult";

const emptyRow: ExistingMatchRow = {
  matchId: "1",
  header: "HD1",
  players: ["0", "0", "0", "0"],
  playerLabels: ["", "", "", ""],
  sets: ["", "", ""],
  winner: "0",
};

function makePage(rows: ExistingMatchRow[], resultEntered: string | null = null) {
  return {
    $$eval: jest.fn((selector: string) =>
      Promise.resolve(selector === "th" ? resultEntered : rows)
    ),
  };
}

/**
 * Runs the function readExistingResult hands to the browser against a minimal fake form,
 * so what is read from each select is tested, not only the filtering afterwards.
 */
function makeDomPage(
  form: {
    header: string;
    matchId: string;
    selects: Record<string, { value: string; text: string }>;
  }[]
) {
  const elements: Record<string, unknown> = {};
  for (const row of form) {
    for (const [suffix, { value, text }] of Object.entries(row.selects)) {
      elements[`match_${row.matchId}_${suffix}`] = {
        value,
        selectedIndex: 1,
        options: [{ textContent: "" }, { textContent: text }],
      };
    }
    for (const set of [1, 2, 3]) {
      elements[`match_${row.matchId}_set_${set}`] ??= { value: "" };
    }
    elements[`match_${row.matchId}_winner`] ??= { value: "0" };
  }
  const selects = form.map((row) => ({
    id: `match_${row.matchId}_t1p1`,
    closest: () => ({ querySelector: () => ({ textContent: ` ${row.header} ` }) }),
  }));

  return {
    $$eval: jest.fn((selector: string, fn: (els: unknown[]) => unknown) =>
      Promise.resolve(selector === "th" ? null : fn(selects))
    ),
    document: { getElementById: (id: string) => elements[id] ?? null },
  };
}

async function filledRowsOf(rows: ExistingMatchRow[]) {
  const { filledRows } = await readExistingResult({ page: makePage(rows) as never });
  return filledRows;
}

describe("readExistingResult", () => {
  it("reads the game rows from the player selects", async () => {
    const page = makePage([emptyRow]);

    await readExistingResult({ page: page as never });

    expect(page.$$eval).toHaveBeenCalledWith(
      'select[id^="match_"][id$="_t1p1"]',
      expect.any(Function)
    );
  });

  it("returns no rows when nothing is filled", async () => {
    const emptyWinner = { ...emptyRow, players: ["", "", "", ""], winner: "" };

    await expect(filledRowsOf([emptyRow, emptyWinner])).resolves.toEqual([]);
  });

  it("returns a row with a selected player", async () => {
    const row = { ...emptyRow, players: ["12345", "0", "0", "0"] };

    await expect(filledRowsOf([emptyRow, row])).resolves.toEqual([row]);
  });

  it("returns a row with a set score", async () => {
    const row = { ...emptyRow, sets: ["21-18", "", ""] };

    await expect(filledRowsOf([row])).resolves.toEqual([row]);
  });

  it("returns a row with only a winner", async () => {
    const row = { ...emptyRow, winner: "7" };

    await expect(filledRowsOf([row])).resolves.toEqual([row]);
  });

  it("returns who entered the team result when toernooi.nl shows it", async () => {
    const page = makePage([emptyRow], "BARET BC on Tue 21/04/2026 17:03");

    await expect(readExistingResult({ page: page as never })).resolves.toEqual({
      rows: [emptyRow],
      filledRows: [],
      resultEntered: "BARET BC on Tue 21/04/2026 17:03",
    });
    expect(page.$$eval).toHaveBeenCalledWith("th", expect.any(Function));
  });

  it("fails with a coded error when the form shows no game rows, instead of reporting it empty", async () => {
    await expect(readExistingResult({ page: makePage([]) as never })).rejects.toMatchObject({
      code: EnterScoresErrorCode.EXISTING_RESULT_UNREADABLE,
    });
  });

  describe("reading the form", () => {
    const originalDocument = (global as { document?: unknown }).document;
    afterEach(() => {
      (global as { document?: unknown }).document = originalDocument;
    });

    it("returns the selected option text of the four player selects as playerLabels", async () => {
      const page = makeDomPage([
        {
          header: "HD1",
          matchId: "11",
          selects: {
            t1p1: { value: "901", text: "Jan Peeters (50012345)" },
            t1p2: { value: "902", text: "Piet Smet (50012346)" },
            t2p1: { value: "903", text: "Ann Wouters (50012347)" },
            t2p2: { value: "0", text: "" },
          },
        },
      ]);
      (global as { document?: unknown }).document = page.document;

      const { rows, filledRows } = await readExistingResult({ page: page as never });

      expect(filledRows).toEqual([
        {
          matchId: "11",
          header: "HD1",
          players: ["901", "902", "903", "0"],
          playerLabels: [
            "Jan Peeters (50012345)",
            "Piet Smet (50012346)",
            "Ann Wouters (50012347)",
            "",
          ],
          sets: ["", "", ""],
          winner: "0",
        },
      ]);
      expect(rows).toEqual(filledRows);
    });

    it("returns every row, filled or not, in rows", async () => {
      const page = makeDomPage([
        { header: "HD1", matchId: "11", selects: { t1p1: { value: "0", text: "" } } },
        { header: "HD2", matchId: "12", selects: { t1p1: { value: "5", text: "X (1)" } } },
      ]);
      (global as { document?: unknown }).document = page.document;

      const { rows, filledRows } = await readExistingResult({ page: page as never });

      expect(rows.map((r) => r.header)).toEqual(["HD1", "HD2"]);
      expect(filledRows.map((r) => r.header)).toEqual(["HD2"]);
    });
  });

  it("returns no team result when the form has none", async () => {
    const { resultEntered } = await readExistingResult({
      page: makePage([emptyRow]) as never,
    });

    expect(resultEntered).toBeNull();
  });
});
