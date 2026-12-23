jest.mock("@badman/backend-database", () => {
  class FakeModel {
    constructor(values: Record<string, unknown>) {
      Object.assign(this, values);
    }
    toJSON() {
      return { ...this };
    }
  }
  class Player extends FakeModel {
    static findAll = jest.fn();
    static bulkCreate = jest.fn().mockResolvedValue(undefined);
    id: string;
    constructor(values: Record<string, unknown>) {
      super(values);
      this.id = `new-${values["memberId"]}`;
    }
  }
  class RankingPlace extends FakeModel {
    static bulkCreate = jest.fn().mockResolvedValue(undefined);
    static findAll = jest.fn();
  }
  return {
    Player,
    RankingLastPlace: {},
    RankingPlace,
    RankingSystem: { findOne: jest.fn() },
    // The real helpers: the sync must put active players first the way they do.
    activeFirst: jest.requireActual("@badman/backend-database").activeFirst,
    logStillDeleted: jest.requireActual("@badman/backend-database").logStillDeleted,
    restoreForSync: jest.fn().mockResolvedValue([]),
  };
});

jest.mock("@badman/backend-queue", () => ({
  Sync: { CheckRanking: "check-ranking" },
  jobOptions: (name: string, overrides: object) => ({ policyOf: name, ...overrides }),
}));

jest.mock("../../../utils", () => ({
  ...jest.requireActual("../../../utils"),
  // Stand-ins for the two kinds of remap rule: by memberId and by name.
  correctWrongPlayers: jest.fn((player: { memberId?: string; firstName?: string }) => {
    if (player.memberId === "REMAPPED") {
      return { ...player, memberId: "OWN" };
    }
    if (player.firstName === "Renamed") {
      return { ...player, firstName: "Corrected", memberId: "OTHER" };
    }
    return player;
  }),
  ensureDefaultRanking: jest.fn(),
}));

import { Player, RankingPlace, restoreForSync } from "@badman/backend-database";
import { Logger } from "@nestjs/common";
import { RankingSyncer } from "../ranking-sync";

const CATEGORIES = [
  { name: "HE/SM", code: "single-m" },
  { name: "DE/SD", code: "single-f" },
  { name: "HD/DM", code: "double-m" },
  { name: "DD", code: "double-f" },
  { name: "GD H/DX M", code: "mix-m" },
  { name: "GD D/DX D", code: "mix-f" },
];

const PUBLICATION = {
  usedForUpdate: false,
  code: "pub-1",
  name: "Week 44",
  year: "2026",
  week: "44",
  publicationDate: "2026-10-26",
  visible: true,
  date: new Date("2026-10-26"),
};

const RANKING = {
  visualCode: "ranking-code",
  system: { id: "system-1" },
  startDate: new Date("2026-07-01"),
};

function points(memberId: string, level: number, name = `Player ${memberId}`) {
  return {
    Player1: { MemberID: memberId, Name: name },
    Level: level,
    Totalpoints: level * 100,
    Rank: level,
  };
}

async function syncPublication(
  pointsByCategory: Record<string, ReturnType<typeof points>[]>,
  traceMemberIds: ReadonlySet<string> = new Set()
) {
  const visualService = {
    getPoints: jest.fn(
      async (_ranking: string, _publication: string, category: string) =>
        pointsByCategory[category] ?? []
    ),
  };
  const syncer = new RankingSyncer(visualService as never, {} as never, {} as never);

  await (
    syncer as unknown as {
      processSinglePublication: (...args: unknown[]) => Promise<unknown>;
    }
  ).processSinglePublication(PUBLICATION, CATEGORIES, RANKING, {}, traceMemberIds);

  return (RankingPlace.bulkCreate as jest.Mock).mock.calls.flatMap(([chunk]) => chunk);
}

function placeOf(places: Record<string, unknown>[], playerId: string) {
  return places.find((place) => place["playerId"] === playerId);
}

type PlayerQuery = { where: { memberId: Record<symbol, string[]> } };

function requestedMemberIds({ where }: PlayerQuery) {
  return Object.getOwnPropertySymbols(where.memberId).flatMap((op) => where.memberId[op]);
}

describe("RankingSyncer.processSinglePublication", () => {
  let log: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, "log").mockImplementation();
    jest.spyOn(Logger.prototype, "warn").mockImplementation();
    jest.spyOn(Logger.prototype, "debug").mockImplementation();
    (Player.findAll as jest.Mock).mockImplementation(async (query: PlayerQuery) =>
      [{ id: "player-own", memberId: "OWN" }].filter((player) =>
        requestedMemberIds(query).includes(player.memberId)
      )
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it.each([
    ["the player's own memberId comes first", [points("OWN", 4), points("REMAPPED", 11)]],
    ["the remapped memberId comes first", [points("REMAPPED", 11), points("OWN", 4)]],
  ])("ranks each federation memberId on its own player when %s", async (_, doubles) => {
    const places = await syncPublication({ "double-m": doubles });

    expect(placeOf(places, "player-own")).toMatchObject({ double: 4, doublePoints: 400 });
    expect(placeOf(places, "new-REMAPPED")).toMatchObject({ double: 11 });
  });

  it("looks players up by the memberIds the federation sent", async () => {
    await syncPublication({ "double-m": [points("REMAPPED", 11)] });

    const requested = (Player.findAll as jest.Mock).mock.calls.flatMap(([query]) =>
      requestedMemberIds(query)
    );
    expect(requested).toEqual(["REMAPPED"]);
  });

  it("keeps the federation memberId on a new player while correcting the name", async () => {
    await syncPublication({ "single-m": [points("NEW1", 9, "Renamed Person")] });

    const created = (Player.bulkCreate as jest.Mock).mock.calls.flatMap(([rows]) => rows);
    expect(created).toEqual([
      expect.objectContaining({ memberId: "NEW1", firstName: "Corrected", lastName: "Person" }),
    ]);
  });

  it("ranks the first player found when two players share a memberId (BAD-417, E4)", async () => {
    (Player.findAll as jest.Mock).mockImplementation(async () => [
      { id: "player-first", memberId: "DUP" },
      { id: "player-second", memberId: "DUP" },
    ]);

    const places = await syncPublication({ "single-m": [points("DUP", 5)] });

    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({ playerId: "player-first", single: 5 });
  });

  it("restores a deleted player the federation still ranks instead of creating one (BAD-475)", async () => {
    const deleted = { id: "player-deleted", memberId: "GONE", deletedAt: new Date() };
    (Player.findAll as jest.Mock).mockImplementation(async () => [deleted]);

    const places = await syncPublication({ "single-m": [points("GONE", 7)] });

    expect((Player.findAll as jest.Mock).mock.calls[0][0]).toMatchObject({ paranoid: false });
    expect(restoreForSync).toHaveBeenCalledWith("Player", [deleted], expect.anything());
    expect(Player.bulkCreate).not.toHaveBeenCalled();
    expect(places[0]).toMatchObject({ playerId: "player-deleted", single: 7 });
  });

  it("ranks the active player when a deleted one shares its memberId (BAD-475)", async () => {
    (Player.findAll as jest.Mock).mockImplementation(async () => [
      { id: "player-deleted", memberId: "DUP", deletedAt: new Date() },
      { id: "player-active", memberId: "DUP", deletedAt: null },
    ]);

    const places = await syncPublication({ "single-m": [points("DUP", 5)] });

    expect(places[0]).toMatchObject({ playerId: "player-active" });
  });

  it("creates one new player for a memberId listed twice in a category", async () => {
    await syncPublication({ "single-m": [points("NEW2", 9), points("NEW2", 8)] });

    const created = (Player.bulkCreate as jest.Mock).mock.calls.flatMap(([rows]) => rows);
    expect(created).toHaveLength(1);
  });

  it("combines the categories of a single memberId into one place", async () => {
    const places = await syncPublication({
      "single-m": [points("OWN", 6)],
      "double-m": [points("OWN", 4)],
      "mix-m": [points("OWN", 6)],
    });

    expect(places).toHaveLength(1);
    expect(places[0]).toMatchObject({ playerId: "player-own", single: 6, double: 4, mix: 6 });
  });

  it("logs every level written for a traced memberId and nothing for the others", async () => {
    await syncPublication(
      { "single-m": [points("OWN", 6), points("NEW1", 9)], "double-m": [points("OWN", 4)] },
      new Set(["OWN"])
    );

    const traced = log.mock.calls
      .map(([message]) => `${message}`)
      .filter((m) => m.includes("[trace]"));
    expect(traced).toEqual([
      expect.stringMatching(/Week 44 single M: memberId OWN -> player player-own, level 6/),
      expect.stringMatching(/Week 44 double M: memberId OWN -> player player-own, level 4/),
    ]);
  });
});

/**
 * The publications step marks the evaluations with the ranking system's
 * update interval (C700 art. 713.1; BAD-406): every month for the current
 * system, every two months for the one used before 1 July 2024.
 */
describe("RankingSyncer publications step (BAD-406)", () => {
  // 2 February 2026 is the first Monday of February, a month the old
  // two-monthly schedule skipped.
  const FEBRUARY_EVALUATION = {
    Code: "pub-feb",
    Name: "Week 6",
    PublicationDate: "2026-02-02",
    Visible: true,
  };

  async function usedForUpdate(updateIntervalAmount: number) {
    const visualService = { getPublications: jest.fn().mockResolvedValue([FEBRUARY_EVALUATION]) };
    const syncer = new RankingSyncer(visualService as never, {} as never, {} as never);
    const system = {
      id: "system-1",
      updateIntervalAmount,
      updateIntervalUnit: "months",
      save: jest.fn(),
    };
    jest
      .spyOn(syncer.processor, "getData")
      .mockReturnValue({ visualCode: "ranking-code", system } as never);

    const step = (
      syncer as unknown as {
        getPublications: () => {
          execute: (
            args: unknown
          ) => Promise<{ visiblePublications: { usedForUpdate: boolean }[] }>;
        };
      }
    ).getPublications();
    const { visiblePublications } = await step.execute({ transaction: {} });
    return visiblePublications.map((p) => p.usedForUpdate);
  }

  afterEach(() => jest.restoreAllMocks());

  it("marks the first Monday of February as an evaluation for a monthly system", async () => {
    expect(await usedForUpdate(1)).toEqual([true]);
  });

  it("does not for the system with an evaluation every two months", async () => {
    expect(await usedForUpdate(2)).toEqual([false]);
  });
});

describe("RankingSyncer queue step (spec 041, FR-034)", () => {
  function queueStep(rankingQ: { addBulk: jest.Mock }) {
    const syncer = new RankingSyncer({} as never, rankingQ as never, {} as never);
    jest.spyOn(syncer.processor, "getData").mockReturnValue({
      system: { id: "system-1" },
      visiblePublications: [{ date: new Date("2026-10-26") }],
    } as never);
    return (
      syncer as unknown as {
        queueMissingRankingPlayers: () => { execute: (args: unknown) => Promise<unknown> };
      }
    ).queueMissingRankingPlayers();
  }

  beforeEach(() => {
    jest.spyOn(Logger.prototype, "log").mockImplementation();
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  it("queues a ranking check per player in one awaited bulk add", async () => {
    (RankingPlace.findAll as jest.Mock).mockResolvedValue([{ id: "p-1" }, { id: "p-2" }]);
    const rankingQ = { addBulk: jest.fn().mockResolvedValue([]) };

    await queueStep(rankingQ).execute({ transaction: {} });

    expect(rankingQ.addBulk).toHaveBeenCalledWith(
      ["p-1", "p-2"].map((playerId) => ({
        name: "check-ranking",
        data: { playerId },
        opts: { policyOf: "check-ranking", priority: 9999 },
      }))
    );
  });

  it("fails the step when the queue rejects the jobs", async () => {
    (RankingPlace.findAll as jest.Mock).mockResolvedValue([{ id: "p-1" }]);
    const rankingQ = { addBulk: jest.fn().mockRejectedValue(new Error("redis down")) };

    await expect(queueStep(rankingQ).execute({ transaction: {} })).rejects.toThrow("redis down");
  });
});
