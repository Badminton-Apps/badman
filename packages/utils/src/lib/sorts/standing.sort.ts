/**
 * Orders standings by C320 art. 61§1 (BAD-70): encounter points, encounters
 * won, then the balance of matches, games and points won and lost. Badman's
 * Standing calls a match a "game" and a game a "set".
 *
 * A stored position wins: teams with one come first, in that order, and teams
 * without one follow, ranked by the criteria. Position 0 (or none) means "not
 * ranked yet": the sync resets every position to 0 (`restartCount()`) before
 * it ranks the teams again.
 *
 * Not covered yet: head-to-head results (61§2) and tied teams on a promotion
 * or relegation place (61§3), both open questions in S3 session 4.
 */
export const sortStanding = (a: Partial<SortStandingType>, b: Partial<SortStandingType>) => {
  if (a.position && b.position) {
    return a.position - b.position;
  }
  if (a.position || b.position) {
    return a.position ? -1 : 1; // a ranked team comes before an unranked one
  }

  const criteria = [
    (s: Partial<SortStandingType>) => s.points ?? 0,
    (s: Partial<SortStandingType>) => s.won ?? 0,
    (s: Partial<SortStandingType>) => (s.gamesWon ?? 0) - (s.gamesLost ?? 0),
    (s: Partial<SortStandingType>) => (s.setsWon ?? 0) - (s.setsLost ?? 0),
    (s: Partial<SortStandingType>) => (s.totalPointsWon ?? 0) - (s.totalPointsLost ?? 0),
  ];

  for (const criterion of criteria) {
    const difference = criterion(b) - criterion(a);
    if (difference !== 0) {
      return difference; // higher value comes first
    }
  }

  return 0;
};

type SortStandingType = {
  points: number | null;
  won: number;
  tied: number;
  lost: number;
  gamesWon: number;
  gamesLost: number;
  setsWon: number;
  setsLost: number;
  totalPointsWon: number;
  totalPointsLost: number;
  position?: number | null;
};
