jest.mock("@badman/backend-database", () => ({
  ...jest.requireActual("@badman/backend-database"),
  findLatestRankingPlaces: jest.fn(),
  findEnrollmentRankingPlaces: jest.fn(),
}));

import {
  Assembly,
  Club,
  ClubPlayerMembership,
  EncounterCompetition,
  LatestRankingPlace,
  Player,
  RankingSystem,
  Team,
  findEnrollmentRankingPlaces,
  findLatestRankingPlaces,
} from "@badman/backend-database";
import { AssemblyValidationService } from "./assembly.service";

/**
 * The rankings of the line-up check (BAD-409 pinned them, BAD-407 changed
 * them per Badminton Vlaanderen's answer A4):
 * - who may play and the titular index: the May ranking, the enrollment
 *   ranking of the season (newest evaluation up to and including 7 May);
 * - the order of the players: the ranking on the playing date of the
 *   encounter, any publication, also when the line-up is checked later.
 * Tests run with TZ=Europe/Brussels, as production does (jest.global-setup.js).
 */
const PLAYER_ID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12";
const OTHER_ID = "c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a14";
const TEAM_ID = "b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a13";
const latest = findLatestRankingPlaces as jest.MockedFunction<typeof findLatestRankingPlaces>;
const may = findEnrollmentRankingPlaces as jest.MockedFunction<typeof findEnrollmentRankingPlaces>;

type Internals = {
  getDrawAndSubEvent: () => Promise<unknown>;
  getSeasonSubEventsWithCache: () => Promise<unknown>;
  getClubTeamsWithCache: () => Promise<unknown>;
  getMembershipsWithCache: () => Promise<unknown>;
  batchFetchPlayersWithCache: (
    ids: string[],
    system: RankingSystem,
    season: number
  ) => Promise<Player[]>;
};

const place = (levels: Partial<LatestRankingPlace>) => levels as LatestRankingPlace;

describe("AssemblyValidationService ranking dates (BAD-407)", () => {
  let service: AssemblyValidationService;
  let internals: Internals;

  beforeEach(() => {
    service = new AssemblyValidationService();
    internals = service as unknown as Internals;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    latest.mockReset();
    may.mockReset();
  });

  describe("fetchData", () => {
    const fetchFor = async (
      encounterDate: Date | null,
      now = "2027-01-10T10:00:00.000Z",
      keptRankingDate: string | null = null
    ) => {
      jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate"] }).setSystemTime(new Date(now));

      jest.spyOn(Team, "findByPk").mockResolvedValue({
        id: TEAM_ID,
        season: 2026,
        clubId: "club-1",
        type: "M",
        teamNumber: 1,
        link: "link-1",
      } as unknown as Team);
      jest.spyOn(Team, "findOne").mockResolvedValue(null);
      jest
        .spyOn(EncounterCompetition, "findByPk")
        .mockResolvedValue(
          encounterDate ? ({ id: "encounter-1", date: encounterDate } as never) : null
        );
      jest
        .spyOn(RankingSystem, "findByPk")
        .mockResolvedValue({ id: "system-1", amountOfLevels: 12, maxDiffLevels: 2 } as never);
      jest.spyOn(internals, "getDrawAndSubEvent").mockResolvedValue({
        draw: null,
        // No line-up setting on the event: it is not used anymore.
        subEvent: {
          id: "sub-1",
          getEventCompetition: jest.fn().mockResolvedValue({ season: 2026 }),
        },
      });
      jest.spyOn(internals, "getSeasonSubEventsWithCache").mockResolvedValue([]);
      jest.spyOn(internals, "getClubTeamsWithCache").mockResolvedValue([]);
      jest.spyOn(internals, "getMembershipsWithCache").mockResolvedValue([]);
      jest.spyOn(Club, "findByPk").mockResolvedValue(null);
      jest.spyOn(ClubPlayerMembership, "findAll").mockResolvedValue([]);
      // The team's own saved line-up carries the kept date; the opponent's has none.
      const findAssembly = jest
        .spyOn(Assembly, "findOne")
        .mockImplementation(async (options) =>
          (options?.where as { teamId?: string })?.teamId === TEAM_ID && keptRankingDate
            ? ({ id: "assembly-1", rankingDate: keptRankingDate } as unknown as Assembly)
            : null
        );
      jest.spyOn(internals, "fetchOtherLineUps").mockResolvedValue([]);
      const fetch = jest
        .spyOn(internals, "batchFetchPlayersWithCache")
        .mockImplementation(async (ids) =>
          ids.map((id) => ({ id, rankingPlaces: [] }) as unknown as Player)
        );
      latest.mockResolvedValue(new Map([[PLAYER_ID, place({ single: 4, double: 8, mix: 7 })]]));

      const data = await service.fetchData({
        teamId: TEAM_ID,
        encounterId: "encounter-1",
        systemId: "system-1",
        single1: PLAYER_ID,
        single2: OTHER_ID,
      });
      return { data, fetch, findAssembly };
    };

    it("asks for the May ranking of the season", async () => {
      const { fetch } = await fetchFor(new Date("2026-11-14T19:00:00.000Z"));
      expect(fetch.mock.calls[0][2]).toBe(2026);
    });

    it("orders by the ranking on the playing date, also when checked later", async () => {
      const { data } = await fetchFor(
        new Date("2026-11-14T19:00:00.000Z"),
        "2027-01-10T10:00:00.000Z"
      );

      expect(latest).toHaveBeenCalledWith({
        playerIds: [PLAYER_ID, OTHER_ID],
        systemId: "system-1",
        onOrBefore: "2026-11-14",
      });
      expect(data.orderRankingDate).toBe("2026-11-14");
    });

    describe("a saved line-up after the start (BAD-456)", () => {
      // 12 December 2026 at 20:00 Brussels.
      const dec12 = new Date("2026-12-12T19:00:00.000Z");

      it("keeps the original date when the encounter is finished on a later date (C320 art. 72§3)", async () => {
        // Saved before the start of 14 November; the encounter now shows 12 December.
        const { data, findAssembly } = await fetchFor(
          dec12,
          "2026-12-13T10:00:00.000Z",
          "2026-11-14"
        );

        expect(findAssembly).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { encounterId: "encounter-1", teamId: TEAM_ID },
            attributes: ["id", "rankingDate"],
            order: [["updatedAt", "DESC"]],
          })
        );
        expect(latest).toHaveBeenCalledWith(expect.objectContaining({ onOrBefore: "2026-11-14" }));
        expect(data.orderRankingDate).toBe("2026-11-14");
      });

      it("uses the new date of an encounter moved in advance, before its start", async () => {
        const { data, findAssembly } = await fetchFor(
          dec12,
          "2026-12-01T10:00:00.000Z",
          "2026-11-14"
        );

        expect(findAssembly).not.toHaveBeenCalledWith(
          expect.objectContaining({ attributes: ["id", "rankingDate"] })
        );
        expect(data.orderRankingDate).toBe("2026-12-12");
      });

      it("uses the playing date for a line-up without a stored date", async () => {
        const { data } = await fetchFor(dec12, "2026-12-13T10:00:00.000Z", null);
        expect(data.orderRankingDate).toBe("2026-12-12");
      });
    });

    it("gives the order levels the C700 fallback (BAD-408)", async () => {
      const { data } = await fetchFor(new Date("2026-11-14T19:00:00.000Z"));

      expect(data.orderLevels?.get(PLAYER_ID)).toEqual({ single: 4, double: 6, mix: 6 });
      expect(data.orderLevels?.get(OTHER_ID)).toEqual({ single: 12, double: 12, mix: 12 });
    });

    it("uses today without an encounter", async () => {
      const { data } = await fetchFor(null, "2026-12-07T23:30:00.000Z");
      expect(data.orderRankingDate).toBe("2026-12-08");
    });
  });

  describe("player cache", () => {
    const systemA = { id: "system-a", amountOfLevels: 12 } as RankingSystem;
    const systemB = { id: "system-b", amountOfLevels: 12 } as RankingSystem;

    it("looks up the enrollment ranking of the season, without the last places", async () => {
      const findAll = jest
        .spyOn(Player, "findAll")
        .mockResolvedValue([{ id: PLAYER_ID } as unknown as Player]);
      may.mockResolvedValue(new Map([[PLAYER_ID, place({ single: 5 })]]));

      const [player] = await internals.batchFetchPlayersWithCache([PLAYER_ID], systemA, 2026);

      expect(may).toHaveBeenCalledWith({
        playerIds: [PLAYER_ID],
        systemId: "system-a",
        season: 2026,
      });
      expect((findAll.mock.calls[0][0] as { include?: unknown }).include).toBeUndefined();
      expect(player.rankingPlaces?.[0]?.single).toBe(5);
    });

    it("gives a player without an enrollment ranking no ranking places", async () => {
      jest.spyOn(Player, "findAll").mockResolvedValue([{ id: PLAYER_ID } as unknown as Player]);
      may.mockResolvedValue(new Map());

      const [player] = await internals.batchFetchPlayersWithCache([PLAYER_ID], systemA, 2026);

      expect(player.rankingPlaces).toEqual([]);
    });

    it("does not reuse a cached player for another season or system (BAD-392)", async () => {
      const findAll = jest
        .spyOn(Player, "findAll")
        .mockImplementation(async () => [{ id: PLAYER_ID } as unknown as Player]);
      may.mockImplementation(async ({ systemId, season }) => {
        const singles: Record<string, number> = {
          "system-a|2025": 5,
          "system-a|2026": 6,
          "system-b|2026": 7,
        };
        return new Map([[PLAYER_ID, place({ single: singles[`${systemId}|${season}`] })]]);
      });

      const first = await internals.batchFetchPlayersWithCache([PLAYER_ID], systemA, 2025);
      const otherSeason = await internals.batchFetchPlayersWithCache([PLAYER_ID], systemA, 2026);
      const otherSystem = await internals.batchFetchPlayersWithCache([PLAYER_ID], systemB, 2026);
      const sameAgain = await internals.batchFetchPlayersWithCache([PLAYER_ID], systemA, 2025);

      expect(findAll).toHaveBeenCalledTimes(3);
      expect(may).toHaveBeenCalledTimes(3);
      expect(first[0].rankingPlaces?.[0]?.single).toBe(5);
      expect(otherSeason[0].rankingPlaces?.[0]?.single).toBe(6);
      expect(otherSystem[0].rankingPlaces?.[0]?.single).toBe(7);
      expect(sameAgain[0]).toBe(first[0]);
    });
  });
});
