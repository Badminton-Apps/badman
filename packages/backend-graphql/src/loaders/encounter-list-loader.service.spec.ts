import {
  Assembly,
  EncounterChange,
  EncounterChangeDate,
  Game,
  GamePlayerMembership,
  Location,
  Player,
  RankingPoint,
} from "@badman/backend-database";
import { GameLinkType } from "@badman/utils";
import { Op } from "sequelize";
import { EncounterListLoaderService } from "./encounter-list-loader.service";

/**
 * Batched lookups for the fields of an encounter list (BAD-415, S2 research B1).
 * Every loader turns the lookups of one request tick into one query.
 */
describe("EncounterListLoaderService", () => {
  let service: EncounterListLoaderService;

  beforeEach(() => {
    service = new EncounterListLoaderService();
  });

  afterEach(() => jest.restoreAllMocks());

  it("loads locations by id in one query", async () => {
    const findAll = jest
      .spyOn(Location, "findAll")
      .mockResolvedValue([{ id: "l2" }, { id: "l1" }] as never);

    const result = await Promise.all([
      service.location("l1"),
      service.location("l2"),
      service.location(null),
    ]);

    expect(findAll).toHaveBeenCalledTimes(1);
    expect(findAll).toHaveBeenCalledWith({
      where: { id: { [Op.in]: ["l1", "l2"] } },
      paranoid: false,
    });
    expect(result.map((l) => l?.id ?? null)).toEqual(["l1", "l2", null]);
  });

  it("loads the competition games of many encounters in one query", async () => {
    const findAll = jest.spyOn(Game, "findAll").mockResolvedValue([
      { id: "g1", linkId: "e1" },
      { id: "g2", linkId: "e2" },
      { id: "g3", linkId: "e1" },
    ] as never);

    const [e1, e2, e3] = await Promise.all([
      service.games("e1"),
      service.games("e2"),
      service.games("e3"),
    ]);

    expect(findAll).toHaveBeenCalledTimes(1);
    expect(findAll).toHaveBeenCalledWith({
      where: { linkId: { [Op.in]: ["e1", "e2", "e3"] }, linkType: GameLinkType.COMPETITION },
    });
    expect(e1.map((g) => g.id)).toEqual(["g1", "g3"]);
    expect(e2.map((g) => g.id)).toEqual(["g2"]);
    expect(e3).toEqual([]);
  });

  it("loads the players of many games with their membership in two queries", async () => {
    const memberships = [
      { gameId: "g1", playerId: "p1", team: 1 },
      { gameId: "g1", playerId: "p2", team: 2 },
      { gameId: "g2", playerId: "p1", team: 1 },
    ];
    jest.spyOn(GamePlayerMembership, "findAll").mockResolvedValue(memberships as never);
    const findPlayers = jest
      .spyOn(Player, "findAll")
      .mockResolvedValue([{ id: "p2" }, { id: "p1" }] as never);

    const [g1, g2] = await Promise.all([service.gamePlayers("g1"), service.gamePlayers("g2")]);

    expect(GamePlayerMembership.findAll).toHaveBeenCalledWith({
      where: { gameId: { [Op.in]: ["g1", "g2"] } },
    });
    expect(findPlayers).toHaveBeenCalledTimes(1);
    expect(findPlayers).toHaveBeenCalledWith({
      where: { id: { [Op.in]: ["p1", "p2"] } },
      paranoid: false,
    });
    expect(g1.map(({ player, membership }) => [player.id, membership.team])).toEqual([
      ["p1", 1],
      ["p2", 2],
    ]);
    expect(g2.map(({ player }) => player.id)).toEqual(["p1"]);
  });

  it("asks for a key once when it is loaded twice in one tick", async () => {
    const findAll = jest.spyOn(Location, "findAll").mockResolvedValue([{ id: "l1" }] as never);

    await Promise.all([service.location("l1"), service.location("l1")]);

    expect(findAll).toHaveBeenCalledTimes(1);
    expect(findAll).toHaveBeenCalledWith({
      where: { id: { [Op.in]: ["l1"] } },
      paranoid: false,
    });
  });

  it("does not query players when the games have no memberships", async () => {
    jest.spyOn(GamePlayerMembership, "findAll").mockResolvedValue([] as never);
    const findPlayers = jest.spyOn(Player, "findAll");

    await expect(service.gamePlayers("g1")).resolves.toEqual([]);
    expect(findPlayers).not.toHaveBeenCalled();
  });

  it("skips memberships whose player no longer exists, like the old join", async () => {
    jest
      .spyOn(GamePlayerMembership, "findAll")
      .mockResolvedValue([{ gameId: "g1", playerId: "gone" }] as never);
    jest.spyOn(Player, "findAll").mockResolvedValue([] as never);

    await expect(service.gamePlayers("g1")).resolves.toEqual([]);
  });

  it("loads ranking points of many games in one query", async () => {
    const findAll = jest.spyOn(RankingPoint, "findAll").mockResolvedValue([
      { id: "r1", gameId: "g1" },
      { id: "r2", gameId: "g1" },
    ] as never);

    const [g1, g2] = await Promise.all([service.rankingPoints("g1"), service.rankingPoints("g2")]);

    expect(findAll).toHaveBeenCalledWith({ where: { gameId: { [Op.in]: ["g1", "g2"] } } });
    expect(g1.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(g2).toEqual([]);
  });

  it("takes the newest change per encounter from one query", async () => {
    const findAll = jest.spyOn(EncounterChange, "findAll").mockResolvedValue([
      // Ordered by createdAt ascending: the last one per encounter is the newest.
      { id: "c1", encounterId: "e1" },
      { id: "c2", encounterId: "e2" },
      { id: "c3", encounterId: "e1" },
    ] as never);

    const result = await Promise.all([
      service.latestChange("e1"),
      service.latestChange("e2"),
      service.latestChange("e3"),
    ]);

    expect(findAll).toHaveBeenCalledWith({
      where: { encounterId: { [Op.in]: ["e1", "e2", "e3"] } },
      order: [
        ["createdAt", "ASC"],
        ["id", "ASC"],
      ],
    });
    expect(result.map((c) => c?.id ?? null)).toEqual(["c3", "c2", null]);
  });

  it("loads ranking points with a plain filter in one query per filter", async () => {
    const findAll = jest.spyOn(RankingPoint, "findAll").mockResolvedValue([
      { id: "r1", gameId: "g1" },
      { id: "r2", gameId: "g2" },
    ] as never);

    const [g1, g2] = await Promise.all([
      service.rankingPoints("g1", { systemId: "s1" }),
      service.rankingPoints("g2", { systemId: "s1" }),
    ]);

    expect(findAll).toHaveBeenCalledTimes(1);
    expect(findAll).toHaveBeenCalledWith({
      where: { [Op.and]: [{ systemId: "s1" }, { gameId: { [Op.in]: ["g1", "g2"] } }] },
    });
    expect(g1.map((r) => r.id)).toEqual(["r1"]);
    expect(g2.map((r) => r.id)).toEqual(["r2"]);
  });

  it("keeps two filters in one tick apart, each with its own query", async () => {
    const findAll = jest
      .spyOn(RankingPoint, "findAll")
      .mockResolvedValueOnce([{ id: "r1", gameId: "g1" }] as never)
      .mockResolvedValueOnce([{ id: "r2", gameId: "g1" }] as never);

    const [primary, all] = await Promise.all([
      service.rankingPoints("g1", { systemId: "s1" }),
      service.rankingPoints("g1"),
    ]);

    expect(findAll).toHaveBeenCalledTimes(2);
    expect(findAll).toHaveBeenNthCalledWith(1, {
      where: { [Op.and]: [{ systemId: "s1" }, { gameId: { [Op.in]: ["g1"] } }] },
    });
    expect(findAll).toHaveBeenNthCalledWith(2, { where: { gameId: { [Op.in]: ["g1"] } } });
    expect(primary.map((r) => r.id)).toEqual(["r1"]);
    expect(all.map((r) => r.id)).toEqual(["r2"]);
  });

  it("loads the dates of many changes in one query", async () => {
    const findAll = jest.spyOn(EncounterChangeDate, "findAll").mockResolvedValue([
      { id: "d1", encounterChangeId: "c1" },
      { id: "d2", encounterChangeId: "c1" },
    ] as never);

    const [c1, c2] = await Promise.all([service.changeDates("c1"), service.changeDates("c2")]);

    expect(findAll).toHaveBeenCalledWith({
      where: { encounterChangeId: { [Op.in]: ["c1", "c2"] } },
    });
    expect(c1.map((d) => d.id)).toEqual(["d1", "d2"]);
    expect(c2).toEqual([]);
  });

  it("loads the assemblies of many encounters in one query", async () => {
    const findAll = jest
      .spyOn(Assembly, "findAll")
      .mockResolvedValue([{ id: "a1", encounterId: "e2" }] as never);

    const [e1, e2] = await Promise.all([service.assemblies("e1"), service.assemblies("e2")]);

    expect(findAll).toHaveBeenCalledWith({ where: { encounterId: { [Op.in]: ["e1", "e2"] } } });
    expect(e1).toEqual([]);
    expect(e2.map((a) => a.id)).toEqual(["a1"]);
  });
});
