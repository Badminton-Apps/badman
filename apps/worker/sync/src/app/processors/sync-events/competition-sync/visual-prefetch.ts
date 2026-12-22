import {
  activeFirst,
  DrawCompetition,
  EncounterCompetition,
  EventCompetition,
  SubEventCompetition,
} from "@badman/backend-database";
import {
  VisualService,
  XmlTeamMatch,
  XmlTournament,
  XmlTournamentDraw,
  XmlTournamentEvent,
} from "@badman/backend-visual";
import { runParallel } from "@badman/utils";
import { getYear, isAfter, isBefore, subWeeks } from "date-fns";
import { fromZonedTime } from "date-fns-tz";
import { Op } from "sequelize";

/** The VisualService methods the competition sync reads from. */
const PREFETCHED_METHODS = [
  "getTournament",
  "getSubEvents",
  "getDraws",
  "getDraw",
  "getClubs",
  "getTeam",
  "getGames",
  "getTeamMatch",
  "getPlayers",
] as const;
type PrefetchedMethod = (typeof PREFETCHED_METHODS)[number];

const isPrefetchedMethod = (name: PropertyKey): name is PrefetchedMethod =>
  (PREFETCHED_METHODS as readonly PropertyKey[]).includes(name);

/**
 * Visual responses fetched before the sync transaction opens (BAD-416, D6).
 *
 * `asVisualService()` returns a VisualService that answers a call from the
 * fetched responses when the method and arguments match exactly, and calls
 * Visual otherwise. So a call the prefetch did not foresee still works, it
 * just runs inside the transaction again. Every answer is a copy: the sync
 * steps change the objects they get.
 */
export class PrefetchedVisualService {
  private readonly responses = new Map<string, unknown>();
  /** Calls answered by Visual during the sync, per method. */
  readonly misses = new Map<string, number>();
  /** Why the prefetch stopped early, if it did; the sync then calls Visual for the rest. */
  failure?: unknown;

  constructor(private readonly visual: VisualService) {}

  private static key(method: PrefetchedMethod, args: unknown[]): string {
    return `${method}:${JSON.stringify(args)}`;
  }

  /** Calls Visual now and keeps the response for the sync. */
  async fetch<M extends PrefetchedMethod>(
    method: M,
    ...args: Parameters<VisualService[M]>
  ): Promise<Awaited<ReturnType<VisualService[M]>>> {
    const call = this.visual[method] as (...a: unknown[]) => Promise<unknown>;
    const response = await call.apply(this.visual, args);
    this.responses.set(PrefetchedVisualService.key(method, args), response);
    return response as Awaited<ReturnType<VisualService[M]>>;
  }

  get size(): number {
    return this.responses.size;
  }

  asVisualService(): VisualService {
    const visual = this.visual;
    return new Proxy(visual, {
      get: (target, prop, receiver) => {
        if (!isPrefetchedMethod(prop)) {
          return Reflect.get(target, prop, receiver);
        }
        return async (...args: unknown[]) => {
          const key = PrefetchedVisualService.key(prop, args);
          if (this.responses.has(key)) {
            return structuredClone(this.responses.get(key));
          }
          this.misses.set(prop, (this.misses.get(prop) ?? 0) + 1);
          const call = target[prop] as (...a: unknown[]) => Promise<unknown>;
          return call.apply(target, args);
        };
      },
    });
  }
}

/**
 * Fetches from Visual what one competition event sync will ask for, with the
 * same arguments the sync steps use, before the sync transaction opens. Only
 * reads the database (outside the transaction) to know the event's season and
 * which encounters are finished; the game step skips those.
 *
 * Mirrors the calls in competition-sync/processors: event (getTournament when
 * the event is new), subEvent (getSubEvents), draw (getDraws), entry (getDraw,
 * getClubs), encounter (getGames), player (getPlayers) and game
 * (getTeamMatch for played, unfinished encounters). getTeam (entries before
 * the season starts) is left to the live fallback.
 *
 * Never throws: at the first failed call it stops, keeps what it fetched and
 * sets `failure`. The steps then make the remaining calls themselves, at the
 * same point as without the prefetch, so a call that fails, or that the sync
 * never reaches because a step stops it, fails or is skipped as before.
 */
export async function prefetchCompetitionVisual(
  visual: VisualService,
  xmlTournament: XmlTournament,
  now: Date = new Date()
): Promise<PrefetchedVisualService> {
  const prefetched = new PrefetchedVisualService(visual);
  try {
    await fetchAll(prefetched, xmlTournament, now);
  } catch (error) {
    prefetched.failure = error;
  }
  return prefetched;
}

async function fetchAll(
  prefetched: PrefetchedVisualService,
  xmlTournament: XmlTournament,
  now: Date
): Promise<void> {
  const code = xmlTournament.Code;

  // A deleted event counts too: the event step restores it (BAD-475). An active event comes
  // first, as in the event step, so both ask Visual for the same season.
  const [event] = activeFirst(
    await EventCompetition.findAll({
      attributes: ["id", "season", "deletedAt"],
      where: {
        [Op.or]: [{ name: `${xmlTournament.Name}` }, { visualCode: `${code}` }],
      },
      paranoid: false,
    })
  );

  let season = event?.season;
  if (!event) {
    const tournament = await prefetched.fetch("getTournament", code);
    season = tournament ? getYear(new Date(tournament.StartDate)) : undefined;
  }
  if (!season) {
    return;
  }

  // subEvent step: canChange = before 1 September of the season
  const subEvents = (
    await prefetched.fetch("getSubEvents", code, !isBefore(now, new Date(`${season}-09-01`)))
  ).filter((e): e is XmlTournamentEvent => !!e);

  // draw step: getDraws(code, internalId of the sub-event)
  const draws = (
    await runParallel(
      subEvents.map(
        (subEvent) => () => prefetched.fetch("getDraws", code, parseInt(subEvent.Code, 10))
      )
    )
  )
    .flat()
    .filter((d): d is XmlTournamentDraw => !!d);

  // entry step: getDraw and getClubs per draw; encounter step: getGames per draw,
  // canChange = after 1 August of the season
  const gamesUseCache = !isAfter(now, new Date(`${season}-08-01`));
  const teamMatches = (
    await runParallel(
      draws.map((draw) => async () => {
        const drawId = parseInt(draw.Code, 10);
        await prefetched.fetch("getDraw", code, drawId);
        return prefetched.fetch("getGames", code, drawId, gamesUseCache);
      })
    )
  )
    .flat()
    .filter((m): m is XmlTeamMatch => !!m);
  await prefetched.fetch("getClubs", code);

  // player step
  await prefetched.fetch("getPlayers", code, false);

  // game step: getTeamMatch for encounters in the past that are not finished
  const finished = event
    ? new Set(
        (
          await EncounterCompetition.findAll({
            attributes: ["visualCode"],
            where: { finished: true },
            include: [
              {
                model: DrawCompetition,
                attributes: [],
                required: true,
                include: [
                  {
                    model: SubEventCompetition,
                    attributes: [],
                    required: true,
                    where: { eventId: event.id },
                  },
                ],
              },
            ],
          })
        ).map((e) => `${e.visualCode}`)
      )
    : new Set<string>();

  const played = teamMatches.flatMap((match) => {
    if (!match.Team1?.Name || !match.Team2?.Name || !match.MatchTime) {
      return [];
    }
    // encounter step: the encounter date is MatchTime in Brussels time
    const date = fromZonedTime(match.MatchTime, "Europe/Brussels");
    return !isAfter(date, now) && !finished.has(`${match.Code}`) ? [{ match, date }] : [];
  });
  await runParallel(
    played.map(({ match, date }) => () => {
      const isLastWeek = isBefore(subWeeks(now, 1), date);
      return prefetched.fetch("getTeamMatch", code, parseInt(match.Code, 10), !isLastWeek);
    })
  );
}
