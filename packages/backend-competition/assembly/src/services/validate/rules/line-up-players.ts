/** The places of a line-up, as players in a check or as player ids in a saved line-up. */
export interface LineUpPlaces<T> {
  single1?: T | null;
  single2?: T | null;
  single3?: T | null;
  single4?: T | null;
  double1?: readonly (T | null | undefined)[] | null;
  double2?: readonly (T | null | undefined)[] | null;
  double3?: readonly (T | null | undefined)[] | null;
  double4?: readonly (T | null | undefined)[] | null;
  subtitudes?: readonly (T | null | undefined)[] | null;
}

/**
 * Everyone on a line-up: single 1 to 4, double 1 to 4, then the substitutes
 * unless `substitutes` is false. Empty places are left out; a player on two
 * places is listed twice, so callers that need each player once dedupe.
 */
export function lineUpPlayers<T>(
  lineUp: LineUpPlaces<T> | null | undefined,
  { substitutes = true }: { substitutes?: boolean } = {}
): T[] {
  if (!lineUp) return [];
  return [
    lineUp.single1,
    lineUp.single2,
    lineUp.single3,
    lineUp.single4,
    ...(lineUp.double1 ?? []),
    ...(lineUp.double2 ?? []),
    ...(lineUp.double3 ?? []),
    ...(lineUp.double4 ?? []),
    ...(substitutes ? (lineUp.subtitudes ?? []) : []),
  ].filter((player): player is T => !!player);
}
