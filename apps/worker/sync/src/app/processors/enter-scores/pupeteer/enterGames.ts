import { EncounterCompetition, Game } from "@badman/backend-database";
import { Logger } from "@nestjs/common";
import { Page } from "puppeteer";
import { selectPlayer } from "./selectPlayer";
import { Transaction } from "sequelize";
import { SubEventTypeEnum } from "@badman/utils";
import { enterScores } from "./enterScores";
import { enterWinner } from "./enterWinner";
import { ASSEMBLY_POSITION_ORDER } from "./assemblyPositions";
import {
  headerForGameOrder,
  isWalkoverOutcome,
  playedGames,
  playedOf,
  validatePlayedGames,
} from "./gameRows";
import { fixMixedDoublesPlayerOrder } from "./fixMixedDoublesPlayerOrder";
import { EnterScoresError, EnterScoresErrorCode } from "../enter-scores.errors";

const PLAYER_POSITIONS = [
  { position: "t1p1", team: 1, player: 1 },
  { position: "t1p2", team: 1, player: 2 },
  { position: "t2p1", team: 2, player: 1 },
  { position: "t2p2", team: 2, player: 2 },
] as const;

type GameAt = [
  encounter: EncounterCompetition,
  order: number | null,
  header: string | null,
  cause: string,
];

function cannotEnterGame(code: EnterScoresErrorCode, ...[encounter, order, header, cause]: GameAt) {
  return new EnterScoresError(
    code,
    `Game ${order ?? "?"} (${header ?? "no row"}) of encounter ${encounter.visualCode} could not be entered: ${cause}`
  );
}

/** The encounter's data cannot be entered; retrying does not help until the data changes. */
const gameNotEntered = (...game: GameAt) =>
  cannotEnterGame(EnterScoresErrorCode.GAME_NOT_ENTERED, ...game);

/**
 * The form was not in a state to take the game (still clearing, not fully loaded, a selection
 * that did not stick). Unlike GAME_NOT_ENTERED this can succeed on a later attempt.
 */
const formNotReady = (...game: GameAt) =>
  cannotEnterGame(EnterScoresErrorCode.ENTER_GAMES, ...game);

/**
 * Find the matchId of the form row with the given header
 * @returns The matchId if the row exists, null otherwise
 */
async function findGameRowByHeader(
  page: Page,
  expectedHeader: string,
  logger?: Logger
): Promise<string | null> {
  try {
    logger?.debug(`Looking for game row with header: "${expectedHeader}"`);

    // Find all table rows that contain the expected header text
    const matchingRows = await page.$$eval(
      "tr",
      (rows, headerText) => {
        const results: { matchId: string; rowIndex: number }[] = [];
        const allHeaders: string[] = [];

        rows.forEach((row, index) => {
          // Look for th elements within this row that contain the expected header text
          const headerCells = Array.from(row.querySelectorAll("th"));

          // Collect all headers for debugging (only if we have header cells)
          if (headerCells.length > 0) {
            headerCells.forEach((cell) => {
              const text = cell.textContent?.trim();
              if (text) allHeaders.push(text);
            });
          }

          for (const headerCell of headerCells) {
            if (headerCell.textContent?.trim() === headerText) {
              // Found a matching header, now look for match inputs in this row
              const matchInputs = row.querySelectorAll('select[id^="match_"]');
              if (matchInputs.length > 0) {
                // Extract matchId from the first match input
                const firstInput = matchInputs[0] as HTMLSelectElement;
                const match = firstInput.id.match(/^match_(.+)_(t1p1|t1p2|t2p1|t2p2)$/);
                if (match) {
                  results.push({ matchId: match[1], rowIndex: index });
                }
              }
              break; // Found the header in this row, no need to check other th elements
            }
          }
        });

        return { results, allHeaders: [...new Set(allHeaders)] };
      },
      expectedHeader
    );

    // Only log detailed header diagnostics for HD1/HD2 to avoid spam
    if (expectedHeader === "HD1" || expectedHeader === "HD2") {
      logger?.debug(`Headers found on page: ${matchingRows.allHeaders.join(", ")}`);
      logger?.debug(`Looking for exact match: "${expectedHeader}"`);
      logger?.debug(
        `Case-sensitive matches: ${matchingRows.allHeaders.filter((h) => h === expectedHeader).length}`
      );
      logger?.debug(
        `Case-insensitive matches: ${matchingRows.allHeaders.filter((h) => h.toLowerCase() === expectedHeader.toLowerCase()).length}`
      );
    }

    if (matchingRows.results.length === 0) {
      logger?.warn(`No rows found with header "${expectedHeader}"`);
      // Only dump available headers for HD1/HD2 to avoid spam
      if (expectedHeader === "HD1" || expectedHeader === "HD2") {
        logger?.warn(`Available headers: ${matchingRows.allHeaders.join(", ")}`);
      }
      return null;
    }

    if (matchingRows.results.length > 1) {
      logger?.warn(`Multiple rows found with header "${expectedHeader}", using the first one`);
    }

    const selectedRow = matchingRows.results[0];
    logger?.debug(
      `Found game row with header "${expectedHeader}" at row index ${selectedRow.rowIndex}, matchId: ${selectedRow.matchId}`
    );

    return selectedRow.matchId;
  } catch (error) {
    logger?.error(`Error finding game row with header "${expectedHeader}":`, error);
    throw error;
  }
}

/**
 * Check if a game row is empty (all player selectors have value "0" or empty)
 * @param page Puppeteer page object
 * @param matchId The matchId to check
 * @param logger Logger instance for debugging
 * @returns True if the row is empty, false otherwise
 */
async function isGameRowEmpty(page: Page, matchId: string, logger?: Logger): Promise<boolean> {
  try {
    const playerPositions = ["t1p1", "t1p2", "t2p1", "t2p2"];
    const nonEmptySelectors: string[] = [];

    for (const position of playerPositions) {
      const selectorId = `match_${matchId}_${position}`;
      const selector = await page.$(`#${selectorId}`);

      if (selector) {
        const selectedValue = await page.evaluate((el) => {
          const select = el as HTMLSelectElement;
          return select.value;
        }, selector);

        // If any selector has a value other than "0" or empty, the row is not empty
        if (selectedValue && selectedValue !== "0") {
          nonEmptySelectors.push(`${selectorId}="${selectedValue}"`);
        }
      } else {
        logger?.warn(`Selector #${selectorId} not found on page`);
      }
    }

    if (nonEmptySelectors.length > 0) {
      logger?.error(
        `Row matchId ${matchId} is not empty. Non-empty selectors: ${nonEmptySelectors.join(", ")}`
      );
      return false;
    }

    logger?.debug(`All selectors for matchId ${matchId} are empty`);
    return true;
  } catch (error) {
    logger?.error(`Error checking if game row is empty for matchId ${matchId}:`, error);
    throw error;
  }
}

/**
 * Enter every played game of the encounter (or, when completing an existing result, only the
 * given games) on the form row of its game order, whatever the saved assemblies say. Each target
 * row must be empty. Throws GAME_NOT_ENTERED, before touching the form, when the game data cannot be
 * entered, and ENTER_GAMES when the form is not in a state to take it; the caller must then not save.
 * @returns The games that were entered
 */
export async function enterGames(
  pupeteer: {
    page: Page | null;
    timeout?: number;
  } = {
    page: null,
    timeout: 5000,
  },
  args: {
    encounter: EncounterCompetition;
    transaction: Transaction;
    logger?: Logger;
    /** Only these games are entered; the rows of all other games are left untouched. */
    games?: Game[];
  }
): Promise<Game[]> {
  const { page } = pupeteer;
  const { encounter, transaction, logger, games: only } = args || {};
  logger?.verbose("enterGames");

  if (!page) {
    throw new Error("No page provided");
  }

  const teamType: SubEventTypeEnum = encounter.home?.type as SubEventTypeEnum;

  if (!teamType) {
    throw new Error(`No teamType found for encounter ${encounter.id}, cannot process games`);
  }

  const games = only ? playedOf(only) : playedGames(encounter);

  const problems = validatePlayedGames(games, teamType);
  if (problems.length > 0) {
    for (const problem of problems) {
      logger?.error(
        `Game ${problem.order ?? "?"} (${problem.header ?? "no row"}) of encounter ${encounter.id}: ${problem.cause}`
      );
    }
    const [first] = problems;
    throw gameNotEntered(encounter, first.order, first.header, first.cause);
  }

  // Resolve every row first, so a missing or filled row is found before anything is typed.
  const rows: { game: Game; header: string; matchId: string }[] = [];
  for (const game of games) {
    const order = game.order as number;
    const header = headerForGameOrder(teamType, order) as string;

    const matchId = await findGameRowByHeader(page, header, logger);
    if (!matchId) {
      throw formNotReady(encounter, order, header, `row ${header} not found on the form`);
    }
    if (!(await isGameRowEmpty(page, matchId, logger))) {
      throw formNotReady(encounter, order, header, `row ${header} is not empty`);
    }
    rows.push({ game, header, matchId });
  }

  for (const { game, header, matchId } of rows) {
    const order = game.order as number;
    logger?.verbose(`Entering game ${game.id} (order ${order}) on row ${header}`);

    if (game.visualCode !== matchId) {
      logger?.log(`Game ${game.id} visualCode ${game.visualCode ?? "unset"} set to ${matchId}`);
    }
    game.visualCode = matchId;

    if (transaction && game.id) {
      try {
        await game.save({ transaction });
      } catch (error) {
        logger?.error(`Failed to save visualCode ${matchId} for game ${game.id}:`, error);
        throw error;
      }
    }

    // Fix player order for MX doubles - male should always be in position 1
    const assemblyPosition = ASSEMBLY_POSITION_ORDER[teamType]?.[order - 1];
    if (teamType === SubEventTypeEnum.MX && assemblyPosition?.startsWith("double")) {
      await fixMixedDoublesPlayerOrder(game, transaction, logger);
    }

    for (const { position, team, player: playerNum } of PLAYER_POSITIONS) {
      const foundPlayer = game.players?.find(
        (p) => p.GamePlayerMembership.team === team && p.GamePlayerMembership.player === playerNum
      );
      if (!foundPlayer?.memberId) continue;

      logger?.log(`Selecting player ${foundPlayer.memberId} for game ${matchId} (${position})`);
      await selectPlayer({ page }, foundPlayer.memberId, position, matchId, logger as Logger);
    }

    const sets: { setNum: number; team1: number | null; team2: number | null }[] = [
      { setNum: 1, team1: game.set1Team1, team2: game.set1Team2 },
      { setNum: 2, team1: game.set2Team1, team2: game.set2Team2 },
      { setNum: 3, team1: game.set3Team1, team2: game.set3Team2 },
    ];

    for (const { setNum, team1, team2 } of sets) {
      if (team1 != null && team2 != null && !(team1 === 0 && team2 === 0)) {
        await enterScores({ page }, setNum, `${team1}-${team2}`, matchId, logger);
      }
    }

    if (isWalkoverOutcome(game)) {
      await enterWinner({ page }, matchId, game.winner, logger);
    }
  }

  logger?.log("Validating all player inputs...");
  await validateAndRefillPlayerInputs({ page }, encounter, games, teamType, logger);

  logger?.log(
    `enterGames completed: entered ${games.length}/${encounter.games?.length ?? 0} games for encounter ${encounter.id}`
  );
  return games;
}

/**
 * Validates all player inputs and refills any that are empty (value of 0).
 * Throws when a player that should be there is still empty.
 */
async function validateAndRefillPlayerInputs(
  pupeteer: {
    page: Page;
  },
  encounter: EncounterCompetition,
  games: Game[],
  teamType: SubEventTypeEnum,
  logger?: Logger
): Promise<void> {
  const { page } = pupeteer;
  logger?.verbose(`validate player inputs`);

  for (const game of games.filter((g) => g.visualCode)) {
    const matchId = game.visualCode;
    const order = game.order as number;
    const header = headerForGameOrder(teamType, order);

    for (const { position, team, player: playerNum } of PLAYER_POSITIONS) {
      const selectorId = `match_${matchId}_${position}`;
      const player = game.players?.find(
        (p) => p.GamePlayerMembership.team === team && p.GamePlayerMembership.player === playerNum
      );
      // A position without a player (e.g. the second one of a single) stays empty.
      if (!player) continue;

      const selector = await page.$(`#${selectorId}`);
      if (!selector) {
        throw formNotReady(encounter, order, header, `${selectorId} not found on the form`);
      }
      const readValue = () => page.evaluate((el) => (el as HTMLSelectElement).value, selector);

      if ((await readValue()) !== "0") continue;

      logger?.warn(`Empty player input detected for ${selectorId}, attempting to refill...`);
      if (player.memberId) {
        await selectPlayer(
          { page },
          player.memberId,
          position,
          matchId as string,
          logger as Logger
        );
        // Give the form a moment to apply the selection before reading it back.
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if ((await readValue()) === "0") {
        throw formNotReady(
          encounter,
          order,
          header,
          `player ${player.memberId ?? player.fullName} could not be selected`
        );
      }
    }
  }
  logger?.log("Player input validation completed");
}
