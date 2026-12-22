import { EncounterCompetition, EventCompetition } from "@badman/backend-database";
import { VisualService, XmlTournament } from "@badman/backend-visual";
import { PrefetchedVisualService, prefetchCompetitionVisual } from "../visual-prefetch";

function makeVisual() {
  return {
    getTournament: jest.fn(),
    getSubEvents: jest.fn().mockResolvedValue([]),
    getDraws: jest.fn().mockResolvedValue([]),
    getDraw: jest.fn().mockResolvedValue({}),
    getClubs: jest.fn().mockResolvedValue([]),
    getTeam: jest.fn(),
    getGames: jest.fn().mockResolvedValue([]),
    getTeamMatch: jest.fn().mockResolvedValue([]),
    getPlayers: jest.fn().mockResolvedValue([]),
    searchEvents: jest.fn().mockResolvedValue(["search result"]),
  };
}
type FakeVisual = ReturnType<typeof makeVisual>;
const asVisual = (visual: FakeVisual) => visual as unknown as VisualService;

const xmlTournament = { Code: "T-1", Name: "Test competition" } as XmlTournament;

describe("PrefetchedVisualService (BAD-416, D6)", () => {
  it("answers a fetched call from the stored response, as a copy", async () => {
    const visual = makeVisual();
    visual.getPlayers.mockResolvedValue([{ MemberID: "1", Name: "A" }]);
    const prefetched = new PrefetchedVisualService(asVisual(visual));
    await prefetched.fetch("getPlayers", "T-1", false);
    const service = prefetched.asVisualService();

    const first = await service.getPlayers("T-1", false);
    first[0].Name = "changed by a step";
    const second = await service.getPlayers("T-1", false);

    expect(visual.getPlayers).toHaveBeenCalledTimes(1);
    expect(second).toEqual([{ MemberID: "1", Name: "A" }]);
    expect(prefetched.misses.size).toBe(0);
  });

  it("calls Visual for a call it did not fetch, and counts it", async () => {
    const visual = makeVisual();
    visual.getDraw.mockResolvedValueOnce({ Code: "1" }).mockResolvedValueOnce({ Code: "2" });
    const prefetched = new PrefetchedVisualService(asVisual(visual));
    await prefetched.fetch("getDraw", "T-1", 1);
    const service = prefetched.asVisualService();

    await expect(service.getDraw("T-1", 2)).resolves.toEqual({ Code: "2" });

    expect(visual.getDraw).toHaveBeenLastCalledWith("T-1", 2);
    expect(prefetched.misses).toEqual(new Map([["getDraw", 1]]));
  });

  it("matches on the arguments, including the cache flag", async () => {
    const visual = makeVisual();
    const prefetched = new PrefetchedVisualService(asVisual(visual));
    await prefetched.fetch("getGames", "T-1", 5, true);

    await prefetched.asVisualService().getGames("T-1", 5, false);

    expect(visual.getGames).toHaveBeenCalledTimes(2);
    expect(prefetched.misses.get("getGames")).toBe(1);
  });

  it("passes other methods through to Visual", async () => {
    const visual = makeVisual();
    const service = new PrefetchedVisualService(asVisual(visual)).asVisualService();

    await expect(service.searchEvents("x")).resolves.toEqual(["search result"]);
  });
});

describe("prefetchCompetitionVisual (BAD-416, D6)", () => {
  // Season 2025-2026, mid-season
  const now = new Date("2026-01-15T12:00:00Z");
  let visual: FakeVisual;
  let findEvent: jest.SpyInstance;
  let findFinished: jest.SpyInstance;

  beforeEach(() => {
    visual = makeVisual();
    findEvent = jest
      .spyOn(EventCompetition, "findAll")
      .mockResolvedValue([{ id: "event-1", season: 2025 } as EventCompetition]);
    findFinished = jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([]);
  });

  afterEach(() => jest.restoreAllMocks());

  it("fetches what the steps ask for, with the arguments they use", async () => {
    visual.getSubEvents.mockResolvedValue([{ Code: "10" }, { Code: "11" }]);
    visual.getDraws.mockImplementation(async (_code: string, subEvent: number) =>
      subEvent === 10 ? [{ Code: "100" }] : [{ Code: "110" }]
    );

    const prefetched = await prefetchCompetitionVisual(asVisual(visual), xmlTournament, now);

    expect(visual.getTournament).not.toHaveBeenCalled();
    // after 1 September of the season: sub-events may come from the cache
    expect(visual.getSubEvents).toHaveBeenCalledWith("T-1", true);
    expect(visual.getDraws.mock.calls).toEqual([
      ["T-1", 10],
      ["T-1", 11],
    ]);
    expect(visual.getDraw.mock.calls).toEqual([
      ["T-1", 100],
      ["T-1", 110],
    ]);
    // after 1 August of the season: games are not read from the cache
    expect(visual.getGames.mock.calls).toEqual([
      ["T-1", 100, false],
      ["T-1", 110, false],
    ]);
    expect(visual.getClubs).toHaveBeenCalledWith("T-1");
    expect(visual.getPlayers).toHaveBeenCalledWith("T-1", false);
    expect(prefetched.size).toBe(9);
  });

  it("takes the season of the active event over a deleted one (BAD-475)", async () => {
    findEvent.mockResolvedValue([
      { id: "old", season: 2025, deletedAt: new Date("2025-12-01") } as EventCompetition,
      { id: "event-1", season: 2026, deletedAt: null } as EventCompetition,
    ]);
    visual.getSubEvents.mockResolvedValue([]);

    await prefetchCompetitionVisual(asVisual(visual), xmlTournament, now);

    expect(findEvent).toHaveBeenCalledWith(expect.objectContaining({ paranoid: false }));
    // the 2026 season starts after now: sub-events may change, so not from the cache
    expect(visual.getSubEvents).toHaveBeenCalledWith("T-1", false);
  });

  it("fetches the team matches of played encounters that are not finished", async () => {
    visual.getSubEvents.mockResolvedValue([{ Code: "10" }]);
    visual.getDraws.mockResolvedValue([{ Code: "100" }]);
    const teams = { Team1: { Name: "Home" }, Team2: { Name: "Away" } };
    visual.getGames.mockResolvedValue([
      // played within the last week: not from the cache
      { Code: "1", MatchTime: "2026-01-12T20:00:00", ...teams },
      // played longer ago: may come from the cache
      { Code: "2", MatchTime: "2025-12-01T20:00:00", ...teams },
      // in the future
      { Code: "3", MatchTime: "2026-02-01T20:00:00", ...teams },
      // finished in Badman
      { Code: "4", MatchTime: "2025-11-01T20:00:00", ...teams },
      // no opponent: the encounter step skips it
      { Code: "5", MatchTime: "2025-11-01T20:00:00", Team1: { Name: "Home" } },
      // not scheduled
      { Code: "6", ...teams },
    ]);
    findFinished.mockResolvedValue([{ visualCode: "4" }]);

    await prefetchCompetitionVisual(asVisual(visual), xmlTournament, now);

    expect(visual.getTeamMatch.mock.calls).toEqual([
      ["T-1", 1, false],
      ["T-1", 2, true],
    ]);
    expect(findFinished).toHaveBeenCalledWith(
      expect.objectContaining({ where: { finished: true } })
    );
  });

  it("reads the season from Visual for a new event", async () => {
    findEvent.mockResolvedValue([]);
    visual.getTournament.mockResolvedValue({ StartDate: "2026-09-01T00:00:00" });
    visual.getSubEvents.mockResolvedValue([{ Code: "10" }]);
    visual.getDraws.mockResolvedValue([{ Code: "100" }]);
    visual.getGames.mockResolvedValue([
      { Code: "1", MatchTime: "2026-01-12T20:00:00", Team1: { Name: "A" }, Team2: { Name: "B" } },
    ]);

    await prefetchCompetitionVisual(asVisual(visual), xmlTournament, now);

    expect(visual.getTournament).toHaveBeenCalledWith("T-1");
    // before 1 September 2026: sub-events are not read from the cache
    expect(visual.getSubEvents).toHaveBeenCalledWith("T-1", false);
    // before 1 August 2026: games may come from the cache
    expect(visual.getGames).toHaveBeenCalledWith("T-1", 100, true);
    // a new event has no finished encounters yet
    expect(findFinished).not.toHaveBeenCalled();
    expect(visual.getTeamMatch).toHaveBeenCalledTimes(1);
  });

  it("stops at the first failed call, keeps what it fetched and leaves the rest to the sync", async () => {
    visual.getSubEvents.mockResolvedValue([{ Code: "10" }, { Code: "11" }]);
    const failure = new Error("Visual timeout");
    visual.getDraws.mockImplementation(async (_code: string, subEvent: number) => {
      if (subEvent === 11) {
        throw failure;
      }
      return [{ Code: "100" }];
    });

    const prefetched = await prefetchCompetitionVisual(asVisual(visual), xmlTournament, now);

    expect(prefetched.failure).toBe(failure);
    expect(visual.getDraw).not.toHaveBeenCalled();
    expect(visual.getPlayers).not.toHaveBeenCalled();
    // What it fetched is still answered; the failed call goes to Visual again
    const service = prefetched.asVisualService();
    await service.getDraws("T-1", 10);
    await expect(service.getDraws("T-1", 11)).rejects.toBe(failure);
    expect(prefetched.misses).toEqual(new Map([["getDraws", 1]]));
  });

  it("does not throw when reading the event fails", async () => {
    const failure = new Error("connection lost");
    findEvent.mockRejectedValue(failure);

    const prefetched = await prefetchCompetitionVisual(asVisual(visual), xmlTournament, now);

    expect(prefetched.failure).toBe(failure);
    expect(prefetched.size).toBe(0);
  });

  it("stops after getTournament when Visual does not know the event", async () => {
    findEvent.mockResolvedValue([]);
    visual.getTournament.mockResolvedValue(undefined);

    const prefetched = await prefetchCompetitionVisual(asVisual(visual), xmlTournament, now);

    expect(prefetched.size).toBe(1);
    expect(visual.getSubEvents).not.toHaveBeenCalled();
  });
});
