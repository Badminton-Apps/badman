import { Logger } from "@nestjs/common";
import { Page } from "puppeteer";
import { EnterScoresError, EnterScoresErrorCode } from "../enter-scores.errors";

export interface ExistingMatchRow {
  matchId: string;
  header: string;
  /** Selected option values of t1p1, t1p2, t2p1, t2p2: toernooi.nl's own player ids. */
  players: string[];
  /** Selected option texts of the same selects; these show the player's member id. */
  playerLabels: string[];
  sets: string[];
  winner: string;
}

export interface ExistingResult {
  /** Every game row on the form, filled or not. */
  rows: ExistingMatchRow[];
  filledRows: ExistingMatchRow[];
  resultEntered: string | null;
}

export function isFilledMatchRow(row: ExistingMatchRow): boolean {
  const hasPlayer = row.players.some((player) => player !== "" && player !== "0");
  const hasSet = row.sets.some((set) => set.trim() !== "");
  const hasWinner = Number(row.winner) > 0;
  return hasPlayer || hasSet || hasWinner;
}

export async function readExistingResult(
  pupeteer: { page: Page },
  args?: { logger?: Logger }
): Promise<ExistingResult> {
  const { logger } = args || {};
  logger?.verbose("readExistingResult");
  const { page } = pupeteer;

  const rows = await page.$$eval('select[id^="match_"][id$="_t1p1"]', (selects) =>
    selects.map((select) => {
      const matchId = select.id.replace(/^match_/, "").replace(/_t1p1$/, "");
      const valueOf = (id: string) =>
        (document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
      const labelOf = (id: string) => {
        const el = document.getElementById(id) as HTMLSelectElement | null;
        return el?.options?.[el.selectedIndex]?.textContent?.trim() ?? "";
      };
      const positions = ["t1p1", "t1p2", "t2p1", "t2p2"];

      return {
        matchId,
        header: select.closest("tr")?.querySelector("th")?.textContent?.trim() ?? "",
        players: positions.map((p) => valueOf(`match_${matchId}_${p}`)),
        playerLabels: positions.map((p) => labelOf(`match_${matchId}_${p}`)),
        sets: [1, 2, 3].map((set) => valueOf(`match_${matchId}_set_${set}`)),
        winner: valueOf(`match_${matchId}_winner`),
      };
    })
  );

  // No rows means the form did not load or its markup changed; reading that as "empty"
  // would let the push overwrite a result we could not see.
  if (rows.length === 0) {
    throw new EnterScoresError(
      EnterScoresErrorCode.EXISTING_RESULT_UNREADABLE,
      "No game rows found on the encounter form; cannot check for an existing result"
    );
  }

  // A team result entered on its own (e.g. a forfeit) leaves the game rows empty;
  // toernooi.nl then only shows who entered it in the header table.
  const resultEntered = await page.$$eval("th", (headers) => {
    const label = headers.find((th) =>
      /result entered|uitslag ingevoerd/i.test(th.textContent ?? "")
    );
    return label?.nextElementSibling?.textContent?.trim() || null;
  });

  return { rows, filledRows: rows.filter(isFilledMatchRow), resultEntered };
}
