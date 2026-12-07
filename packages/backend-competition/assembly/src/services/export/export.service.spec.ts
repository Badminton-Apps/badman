jest.mock("@badman/backend-database", () => ({
  ...jest.requireActual("@badman/backend-database"),
  findEnrollmentRankingPlaces: jest.fn(),
}));

import {
  LatestRankingPlace,
  Player,
  RankingSystem,
  Team,
  findEnrollmentRankingPlaces,
} from "@badman/backend-database";
import { AssemblyExportService } from "./export.service";

/**
 * Characterization tests (BAD-409) for the ranking date of the line-up export:
 * the enrollment ranking of the season, the newest update publication of the
 * primary system up to and including 7 May. Since BAD-401 the export uses
 * findEnrollmentRankingPlaces (it was 10 June before); that lookup's own spec
 * pins the date.
 * Tests run with TZ=Europe/Brussels, as production does (jest.global-setup.js).
 */
describe("AssemblyExportService ranking date (characterization)", () => {
  const lookup = findEnrollmentRankingPlaces as jest.MockedFunction<
    typeof findEnrollmentRankingPlaces
  >;

  const getPlayersFor = async (season: number, teams: Team[]) => {
    const service = new AssemblyExportService();
    service.system = { id: "system-1" } as RankingSystem;
    return (
      service as unknown as { _getPlayers: (teams: Team[], season: number) => Promise<Player[]> }
    )._getPlayers(teams, season);
  };

  const team = (...ids: string[]) =>
    ({
      getPlayers: jest.fn().mockResolvedValue(ids.map((id) => ({ id }) as Player)),
    }) as unknown as Team;

  afterEach(() => {
    lookup.mockReset();
  });

  it("takes the enrollment ranking of the system for the season", async () => {
    lookup.mockResolvedValue(new Map());
    await getPlayersFor(2026, [team("player-1")]);

    expect(lookup).toHaveBeenCalledWith({
      playerIds: ["player-1"],
      systemId: "system-1",
      season: 2026,
    });
  });

  it("uses the given season, not the current year", async () => {
    lookup.mockResolvedValue(new Map());
    await getPlayersFor(2024, [team("player-1")]);

    expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ season: 2024 }));
  });

  it("looks up each player once and attaches the place as rankingPlaces[0]", async () => {
    lookup.mockResolvedValue(new Map([["player-1", { single: 6 } as LatestRankingPlace]]));
    const players = await getPlayersFor(2026, [team("player-1", "player-2"), team("player-1")]);

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0].playerIds).toEqual(["player-1", "player-2"]);
    expect(players.map((p) => p.id)).toEqual(["player-1", "player-2"]);
    expect(players[0].rankingPlaces?.[0]?.single).toBe(6);
    expect(players[1].rankingPlaces).toEqual([]);
  });

  it("shows the enrollment levels with the C700 fallback and the last place (BAD-401)", () => {
    const service = new AssemblyExportService();
    service.system = { id: "system-1", amountOfLevels: 12 } as RankingSystem;
    const row = (service as unknown as { _getPlayerRow: (p: Player) => unknown[] })._getPlayerRow({
      gender: "M",
      firstName: "A",
      lastName: "B",
      rankingPlaces: [{ single: 6, double: null, mix: 7 }],
      rankingLastPlaces: [{ single: 5, double: 5, mix: 6 }],
    } as unknown as Player);

    expect(row).toEqual(["M", "A", "B", 6, 8, 7, 5, 5, 6]);
  });

  it("still loads the last place of the system with the players", async () => {
    lookup.mockResolvedValue(new Map());
    const t = team("player-1");
    await getPlayersFor(2026, [t]);

    const { include } = (t.getPlayers as jest.Mock).mock.calls[0][0];
    expect(include).toHaveLength(1);
    expect(include[0].where).toEqual({ systemId: "system-1" });
  });
});
