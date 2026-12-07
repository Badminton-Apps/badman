import { EncounterCompetition, Game } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { ASSEMBLY_POSITION_ORDER, getHeaderForAssemblyPosition } from "./assemblyPositions";

export interface GameRowProblem {
  order: number | null;
  header: string | null;
  cause: string;
}

/** The form header of the row a game of this order belongs on, or null when there is none. */
export function headerForGameOrder(teamType: SubEventTypeEnum, order: number): string | null {
  const positions = ASSEMBLY_POSITION_ORDER[teamType];
  if (!positions || !Number.isInteger(order) || order < 1 || order > positions.length) {
    return null;
  }
  return getHeaderForAssemblyPosition(teamType, positions[order - 1]);
}

function hasScores(team1: number | null | undefined, team2: number | null | undefined) {
  return team1 != null && team2 != null && !(team1 === 0 && team2 === 0);
}

/** A walkover-type outcome (retired, absent player, not played, ...): the winner code says what happened. */
export function isWalkoverOutcome(game: Game): boolean {
  return game.winner != null && game.winner > 2;
}

export function isPlayedGame(game: Game): boolean {
  if (game.winner != null && game.winner > 0) return true;
  return (
    hasScores(game.set1Team1, game.set1Team2) ||
    hasScores(game.set2Team1, game.set2Team2) ||
    hasScores(game.set3Team1, game.set3Team2)
  );
}

/** The played games among these, sorted by order. */
export function playedOf(games: Game[]): Game[] {
  return games
    .filter(isPlayedGame)
    .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER));
}

export function playedGames(encounter: EncounterCompetition): Game[] {
  return playedOf(encounter.games ?? []);
}

/** Everything that would stop a played game from being entered, found without touching the page. */
export function validatePlayedGames(games: Game[], teamType: SubEventTypeEnum): GameRowProblem[] {
  const problems: GameRowProblem[] = [];
  const seen = new Set<number>();
  const hasRows = !!ASSEMBLY_POSITION_ORDER[teamType];

  for (const game of games) {
    const order = game.order ?? null;
    if (order == null) {
      problems.push({ order: null, header: null, cause: "game without order" });
      continue;
    }

    const header = headerForGameOrder(teamType, order);
    if (!hasRows) {
      problems.push({ order, header: null, cause: `no form rows for team type ${teamType}` });
      continue;
    }
    if (!header) {
      problems.push({
        order,
        header: null,
        cause: `no form row for order ${order} and team type ${teamType}`,
      });
      continue;
    }
    if (seen.has(order)) {
      problems.push({ order, header, cause: `duplicate game order ${order}` });
      continue;
    }
    seen.add(order);

    const withoutMemberId = (game.players ?? []).find((p) => !p.memberId);
    if (withoutMemberId) {
      problems.push({
        order,
        header,
        cause: `player ${withoutMemberId.fullName} has no memberId`,
      });
      continue;
    }

    // Scores without players on one side would be accepted by the form but are not a result.
    // In a walkover-type outcome the absent side may have no players.
    const emptySide = [1, 2].find(
      (team) => !(game.players ?? []).some((p) => p.GamePlayerMembership?.team === team)
    );
    if (emptySide && !isWalkoverOutcome(game)) {
      problems.push({ order, header, cause: `game has no players on team ${emptySide}` });
    }
  }
  return problems;
}
