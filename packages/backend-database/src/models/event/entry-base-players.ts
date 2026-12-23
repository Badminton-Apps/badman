import type { EventEntry } from "./entry.model";

/**
 * The ids of an entry's base players: the players an enrollment is checked on, on submit, on
 * screen and in the CP export. The team's player list fills from line-ups during the season, so
 * it is not used for that (BAD-497).
 */
export function basePlayerIds(entry: Pick<EventEntry, "meta"> | null | undefined): string[] {
  return (entry?.meta?.competition?.players ?? [])
    .map((player) => player.id)
    .filter((id): id is string => !!id);
}
