import { SubEventCompetitionAverageLevel } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";

/** How many games a player played in the sub-event. */
export interface PlayerGames {
  playerId: string;
  gender: "M" | "F";
  games: number;
}

/** A player's current levels in the primary ranking system. */
export interface PlayerLevels {
  playerId: string;
  single?: number | null;
  double?: number | null;
  mix?: number | null;
}

type Discipline = "single" | "double" | "mix";

/**
 * The average level of a sub-event's players per gender (BAD-414, S2 research
 * C4): each player's current level, weighted by the games they played in the
 * sub-event. A level of 0 or none leaves that player out of that discipline,
 * and players without a ranking place are left out entirely, as before.
 * A men's sub-event only gets the men's average, a women's only the women's;
 * any other type gets both, men first.
 */
export function averageLevels(
  players: PlayerGames[],
  places: PlayerLevels[],
  eventType?: SubEventTypeEnum | string
): SubEventCompetitionAverageLevel[] {
  const placeByPlayer = new Map(places.map((place) => [place.playerId, place]));

  const averageFor = (gender: "M" | "F"): SubEventCompetitionAverageLevel => {
    const weighted = players
      .filter((player) => player.gender === gender)
      .map((player) => ({ games: player.games, place: placeByPlayer.get(player.playerId) }))
      .filter((entry) => entry.place !== undefined);

    const discipline = (name: Discipline) => {
      let total = 0;
      let count = 0;
      for (const { games, place } of weighted) {
        const level = place?.[name];
        if (!level) {
          continue;
        }
        total += level * games;
        count += games;
      }
      return { average: total / (count === 0 ? 1 : count), count };
    };

    const single = discipline("single");
    const double = discipline("double");
    const mix = discipline("mix");
    return {
      gender,
      single: single.average,
      singleCount: single.count,
      double: double.average,
      doubleCount: double.count,
      mix: mix.average,
      mixCount: mix.count,
    };
  };

  const result: SubEventCompetitionAverageLevel[] = [];
  if (eventType !== SubEventTypeEnum.F) {
    result.push(averageFor("M"));
  }
  if (eventType !== SubEventTypeEnum.M) {
    result.push(averageFor("F"));
  }
  return result;
}
