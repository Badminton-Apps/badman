import { EventEntry, Team } from "@badman/backend-database";
import { EnrollmentValidationService } from "@badman/backend-enrollment";
import { EnrollmentValidationCacheService } from "./enrollment-validation-cache.service";

describe("EnrollmentValidationCacheService", () => {
  afterEach(() => jest.restoreAllMocks());

  const build = () => {
    const enrollmentService = {
      fetchAndValidate: jest.fn().mockResolvedValue({ teams: [{ id: "team-1" }] }),
    };
    const service = new EnrollmentValidationCacheService(
      enrollmentService as unknown as EnrollmentValidationService
    );
    return { service, enrollmentService };
  };

  it("checks a team on its enrolled base players, not on its player list (BAD-497)", async () => {
    const findAll = jest.spyOn(Team, "findAll").mockResolvedValue([
      {
        id: "team-1",
        clubId: "club-1",
        season: 2026,
        entry: {
          subEventId: "se-1",
          meta: { competition: { players: [{ id: "p1" }, { id: "p2" }] } },
        },
      },
    ] as never);
    const { service, enrollmentService } = build();

    const result = await service.getForTeam({
      id: "team-1",
      clubId: "club-1",
      season: 2026,
    } as Team);

    expect(result).toEqual({ id: "team-1" });
    expect(findAll).toHaveBeenCalledWith({
      where: { clubId: "club-1", season: 2026 },
      include: [{ model: EventEntry }],
    });
    const [team] = enrollmentService.fetchAndValidate.mock.calls[0][0].teams;
    expect(team.basePlayers).toEqual([{ id: "p1" }, { id: "p2" }]);
    expect(team.players).toEqual(["p1", "p2"]);
    expect(team).not.toHaveProperty("backupPlayers");
  });

  it("validates a club and season once for several of its teams", async () => {
    jest.spyOn(Team, "findAll").mockResolvedValue([] as never);
    const { service, enrollmentService } = build();
    const team = (id: string) => ({ id, clubId: "club-1", season: 2026 }) as Team;

    await Promise.all([service.getForTeam(team("a")), service.getForTeam(team("b"))]);

    expect(enrollmentService.fetchAndValidate).toHaveBeenCalledTimes(1);
  });
});
