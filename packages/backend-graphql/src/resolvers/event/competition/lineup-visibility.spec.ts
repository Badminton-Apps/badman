import {
  Assembly,
  EncounterCompetition,
  Game,
  Player,
  Team,
  TeamPlayerMembership,
} from "@badman/backend-database";
import { GameLinkType } from "@badman/utils";
import { Op } from "sequelize";
import {
  canSeeSide,
  getGameLineupAccess,
  filtersOnGamePlayers,
  getLineupAccess,
  getOwnSideAccess,
  isGamePlayed,
  resolveLineupAccess,
  restrictPlayerFilterToPlayedGames,
} from "./lineup-visibility";

const HOUR = 60 * 60 * 1000;
const start = new Date("2026-10-24T18:00:00Z");
const before = new Date(start.getTime() - HOUR);
const after = new Date(start.getTime() + HOUR);

const encounter = {
  id: "enc-1",
  date: start,
  homeTeamId: "home-team",
  awayTeamId: "away-team",
  gameLeaderId: "game-leader",
  tempHomeCaptainId: "temp-home-captain",
  tempAwayCaptainId: undefined,
} as unknown as EncounterCompetition;

const makeUser = (id: string | undefined, permissions: string[] = []) =>
  ({
    id,
    hasAnyPermission: jest.fn(async (required: string[]) =>
      required.some((permission) => permissions.includes(permission))
    ),
  }) as unknown as Player;

describe("line-up visibility", () => {
  let memberships: { teamId: string }[];
  let lineups: Partial<Assembly>[];

  beforeEach(() => {
    memberships = [];
    lineups = [];
    jest.spyOn(Assembly, "findAll").mockImplementation(async () => lineups as Assembly[]);
    jest.spyOn(Team, "findAll").mockResolvedValue([
      { id: "home-team", clubId: "home-club", captainId: "home-captain" },
      { id: "away-team", clubId: "away-club", captainId: "away-captain" },
    ] as unknown as Team[]);
    jest
      .spyOn(TeamPlayerMembership, "findAll")
      .mockImplementation(async () => memberships as unknown as TeamPlayerMembership[]);
  });

  afterEach(() => jest.restoreAllMocks());

  describe("resolveLineupAccess", () => {
    it("gives an anonymous caller nothing, before and after the start", async () => {
      const anonymous = makeUser(undefined);

      await expect(resolveLineupAccess(anonymous, encounter, before)).resolves.toEqual({
        home: false,
        away: false,
      });
      await expect(resolveLineupAccess(anonymous, encounter, after)).resolves.toEqual({
        home: false,
        away: false,
      });
      expect(Team.findAll).not.toHaveBeenCalled();
    });

    it("gives a logged-in player of neither team nothing, before and after the start", async () => {
      const unrelated = makeUser("someone-else");

      await expect(resolveLineupAccess(unrelated, encounter, before)).resolves.toEqual({
        home: false,
        away: false,
      });
      await expect(resolveLineupAccess(unrelated, encounter, after)).resolves.toEqual({
        home: false,
        away: false,
      });
    });

    it.each([
      ["the home captain", "home-captain", { home: true, away: false }],
      ["the away captain", "away-captain", { home: false, away: true }],
      ["the temporary home captain", "temp-home-captain", { home: true, away: false }],
    ])("shows %s only the own line-up before the start", async (_, id, expected) => {
      await expect(resolveLineupAccess(makeUser(id), encounter, before)).resolves.toEqual(expected);
    });

    it("shows a player of the away team only the own line-up before the start", async () => {
      memberships = [{ teamId: "away-team" }];

      await expect(
        resolveLineupAccess(makeUser("away-player"), encounter, before)
      ).resolves.toEqual({ home: false, away: true });
    });

    it.each([
      ["placed in a game", { assembly: { double2: ["someone", "guest"] } }],
      ["listed as a substitute", { assembly: { subtitudes: ["guest"] } }],
      ["the captain of the day", { captainId: "guest", assembly: {} }],
      ["in the line-up kept from the start", { assembly: {}, startAssembly: { single3: "guest" } }],
      ["the captain kept from the start", { assembly: {}, startCaptainId: "guest" }],
    ])("shows a non-member %s of the away line-up only that line-up", async (_, lineup) => {
      lineups = [{ encounterId: "enc-1", teamId: "away-team", ...lineup } as Partial<Assembly>];

      await expect(resolveLineupAccess(makeUser("guest"), encounter, before)).resolves.toEqual({
        home: false,
        away: true,
      }); // The kept line-up is only checked when the query loads it.
      expect(Assembly.findAll).toHaveBeenCalledWith(
        expect.objectContaining({
          attributes: expect.arrayContaining(["startAssembly", "startCaptainId"]),
        })
      );
    });

    it.each([["home-club_edit:team"], ["home-club_enter:results"]])(
      "shows a club admin with %s only the own club's line-up before the start",
      async (permission) => {
        await expect(
          resolveLineupAccess(makeUser("club-admin", [permission]), encounter, before)
        ).resolves.toEqual({ home: true, away: false });
      }
    );

    it("shows the opposing team's line-up from the planned start", async () => {
      await expect(
        resolveLineupAccess(makeUser("away-captain"), encounter, start)
      ).resolves.toEqual({ home: true, away: true });
      await expect(
        resolveLineupAccess(makeUser("home-captain"), encounter, after)
      ).resolves.toEqual({ home: true, away: true });
    });

    it("keeps the opposing line-up hidden when the encounter has no date", async () => {
      await expect(
        resolveLineupAccess(
          makeUser("home-captain"),
          { ...encounter, date: undefined } as unknown as EncounterCompetition,
          after
        )
      ).resolves.toEqual({ home: true, away: false });
    });

    it("shows the game leader nothing before the start", async () => {
      await expect(
        resolveLineupAccess(makeUser("game-leader"), encounter, before)
      ).resolves.toEqual({ home: false, away: false });
    });

    it("shows a game leader who plays for the home team only that line-up before the start", async () => {
      memberships = [{ teamId: "home-team" }];

      await expect(
        resolveLineupAccess(makeUser("game-leader"), encounter, before)
      ).resolves.toEqual({ home: true, away: false });
    });

    it("shows the game leader both line-ups from the start", async () => {
      await expect(resolveLineupAccess(makeUser("game-leader"), encounter, start)).resolves.toEqual(
        { home: true, away: true }
      );
    });

    it("does not count a line-up of another encounter", async () => {
      lineups = [
        { encounterId: "enc-other", teamId: "away-team", assembly: { subtitudes: ["guest"] } },
      ] as Partial<Assembly>[];

      await expect(resolveLineupAccess(makeUser("guest"), encounter, before)).resolves.toEqual({
        home: false,
        away: false,
      });
    });

    it.each([
      ["an encounter admin", makeUser("admin", ["change-any:encounter"])],
      ["a global club admin", makeUser("admin", ["edit-any:club"])],
    ])("shows %s both line-ups before the start", async (_, user) => {
      await expect(resolveLineupAccess(user, encounter, before)).resolves.toEqual({
        home: true,
        away: true,
      });
    });
  });

  describe("getLineupAccess", () => {
    it("answers once per caller and encounter", async () => {
      const user = makeUser("home-captain");

      const first = await getLineupAccess(user, encounter);
      const second = await getLineupAccess(user, encounter);

      expect(second).toEqual(first);
      expect(Team.findAll).toHaveBeenCalledTimes(1);
    });

    it("does not share an answer between callers", async () => {
      const future = { ...encounter, date: new Date(Date.now() + 24 * HOUR) };

      await expect(getLineupAccess(makeUser("home-captain"), future)).resolves.toEqual({
        home: true,
        away: false,
      });
      await expect(getLineupAccess(makeUser("someone-else"), future)).resolves.toEqual({
        home: false,
        away: false,
      });
    });

    it("loads the encounter when only its id is given", async () => {
      const findAll = jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue([{ ...encounter, date: new Date(Date.now() + 24 * HOUR) }] as never);

      await expect(getLineupAccess(makeUser("away-captain"), "enc-1")).resolves.toEqual({
        home: false,
        away: true,
      });
      expect(findAll).toHaveBeenCalledTimes(1);
    });

    it("answers the encounters of one list together, with one query per kind", async () => {
      const user = makeUser("home-captain");
      const future = new Date(Date.now() + 24 * HOUR);
      const list = ["enc-1", "enc-2", "enc-3"].map((id) => ({ ...encounter, id, date: future }));

      const access = await Promise.all(list.map((row) => getLineupAccess(user, row)));

      expect(access).toEqual(list.map(() => ({ home: true, away: false })));
      expect(Team.findAll).toHaveBeenCalledTimes(1);
      expect(TeamPlayerMembership.findAll).toHaveBeenCalledTimes(1);
      expect(Assembly.findAll).toHaveBeenCalledTimes(1);
    });

    it("gives nothing for an encounter that does not exist", async () => {
      jest.spyOn(EncounterCompetition, "findAll").mockResolvedValue([]);

      await expect(getLineupAccess(makeUser("home-captain"), "gone")).resolves.toEqual({
        home: false,
        away: false,
      });
    });
  });

  describe("getOwnSideAccess (BAD-454)", () => {
    // `encounter` started on 24 October 2026, so the opposing team and the game leader would
    // see both line-ups under getLineupAccess.
    it("gives an anonymous caller nothing", async () => {
      await expect(getOwnSideAccess(makeUser(undefined), encounter)).resolves.toEqual({
        home: false,
        away: false,
      });
      expect(Team.findAll).not.toHaveBeenCalled();
    });

    it("gives a captain only the own side, also after the start", async () => {
      await expect(getOwnSideAccess(makeUser("away-captain"), encounter)).resolves.toEqual({
        home: false,
        away: true,
      });
    });

    it("gives the game leader nothing from the start", async () => {
      await expect(getOwnSideAccess(makeUser("game-leader"), encounter)).resolves.toEqual({
        home: false,
        away: false,
      });
    });

    it("gives a team admin of the club that club's side", async () => {
      const admin = makeUser("club-admin", ["home-club_edit:team"]);

      await expect(getOwnSideAccess(admin, encounter)).resolves.toEqual({
        home: true,
        away: false,
      });
    });

    it("gives a global admin both sides", async () => {
      const staff = makeUser("staff", ["change-any:encounter"]);

      await expect(getOwnSideAccess(staff, encounter)).resolves.toEqual({
        home: true,
        away: true,
      });
    });
  });

  describe("getGameLineupAccess", () => {
    const unplayed = {
      winner: 0,
      linkType: GameLinkType.COMPETITION,
      linkId: "enc-1",
    } as unknown as Game;

    it.each([
      ["a home win", 1],
      ["an away forfeit", 5],
    ])("makes a game with %s public", async (_, winner) => {
      const findByPk = jest.spyOn(EncounterCompetition, "findAll");

      await expect(
        getGameLineupAccess(makeUser(undefined), { ...unplayed, winner } as unknown as Game)
      ).resolves.toEqual({ home: true, away: true });
      expect(findByPk).not.toHaveBeenCalled();
    });

    it("leaves tournament games public", async () => {
      await expect(
        getGameLineupAccess(makeUser(undefined), {
          winner: undefined,
          linkType: GameLinkType.TOURNAMENT,
          linkId: "draw-1",
        } as unknown as Game)
      ).resolves.toEqual({ home: true, away: true });
    });

    it("hides an unplayed competition game from an anonymous caller without a lookup", async () => {
      const findByPk = jest.spyOn(EncounterCompetition, "findAll");

      await expect(getGameLineupAccess(makeUser(undefined), unplayed)).resolves.toEqual({
        home: false,
        away: false,
      });
      expect(findByPk).not.toHaveBeenCalled();
    });

    it("applies the encounter's rule to an unplayed competition game", async () => {
      jest
        .spyOn(EncounterCompetition, "findAll")
        .mockResolvedValue([{ ...encounter, date: new Date(Date.now() + 24 * HOUR) }] as never);

      await expect(getGameLineupAccess(makeUser("home-captain"), unplayed)).resolves.toEqual({
        home: true,
        away: false,
      });
    });
  });

  it("does not treat a game loaded without its link type as public", async () => {
    await expect(
      getGameLineupAccess(makeUser(undefined), { winner: 0, linkId: "enc-1" } as unknown as Game)
    ).resolves.toEqual({ home: false, away: false });
  });

  describe("filters on game players", () => {
    const played = { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: 0 }] };

    it("leaves a filter that does not look at game players as it is", () => {
      const where = { date: { [Op.gte]: new Date("2026-10-01") }, homeTeamId: ["team-1"] };

      expect(restrictPlayerFilterToPlayedGames(where, "games.players", "games.winner")).toEqual(
        where
      );
      expect(filtersOnGamePlayers(where, "games.players")).toBe(false);
    });

    it("binds a nested filter on game players to played games and keeps the rest", () => {
      const where = {
        drawId: "draw-1",
        [Op.or]: [{ homeTeamId: ["team-1"] }, { "$games.players.id$": "player-1" }],
      };

      expect(restrictPlayerFilterToPlayedGames(where, "games.players", "games.winner")).toEqual({
        drawId: "draw-1",
        [Op.or]: [
          { homeTeamId: ["team-1"] },
          {
            [Op.and]: [{}, { "$games.players.id$": "player-1" }, { "$games.winner$": played }],
          },
        ],
      });
      expect(filtersOnGamePlayers(where, "games.players")).toBe(true);
    });

    it.each([["$games->players.id$"], ["$games.players.GamePlayerMembership.team$"]])(
      "also recognises %s",
      (key) => {
        expect(filtersOnGamePlayers({ [key]: 1 }, "games.players")).toBe(true);
        expect(
          restrictPlayerFilterToPlayedGames({ [key]: 1 }, "games.players", "games.winner")
        ).toEqual({ [Op.and]: [{}, { [key]: 1 }, { "$games.winner$": played }] });
      }
    );

    it("does not mistake another column for the players", () => {
      expect(filtersOnGamePlayers({ "$games.order$": 1 }, "games.players")).toBe(false);
    });
  });

  it("treats a game without a winner as not played", () => {
    expect(isGamePlayed({ winner: undefined })).toBe(false);
    expect(isGamePlayed({ winner: 0 })).toBe(false);
    expect(isGamePlayed({ winner: 2 })).toBe(true);
  });

  it("maps game side 1 to the home team and 2 to the away team", () => {
    expect(canSeeSide({ home: true, away: false }, 1)).toBe(true);
    expect(canSeeSide({ home: true, away: false }, 2)).toBe(false);
    expect(canSeeSide({ home: true, away: false }, undefined)).toBe(false);
    expect(canSeeSide({ home: true, away: true }, undefined)).toBe(true);
  });
});
