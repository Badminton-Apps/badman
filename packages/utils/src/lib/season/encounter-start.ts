/**
 * Whether an encounter's planned start has passed, the start itself included.
 * Without a date an encounter never starts.
 *
 * C320 art. 75§3 and Badminton Vlaanderen (S4-V2, BAD-494): from the start only
 * the game leader changes the line-up, and the line-up as it was at the start
 * is kept. The line-up check orders a started line-up by the ranking of the date
 * it was checked against before the start (BAD-456).
 */
export function hasEncounterStarted(
  encounter: { date?: Date | string | null },
  now: Date = new Date()
): boolean {
  return !!encounter.date && now >= new Date(encounter.date);
}
