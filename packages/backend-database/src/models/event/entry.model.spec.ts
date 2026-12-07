import "reflect-metadata";
import { SaveOptions } from "sequelize";
import { EventEntry } from "./entry.model";

const PLAYER_UUID = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
const ENTRY_UUID = "b1ffcd00-0d1c-5fg9-cc7e-7cc0ce491b23";
const SUBEVENT_UUID = "c2ggde11-1e2d-6gh0-dd8f-8dd1df502c34";

const makeInstance = (overrides?: {
  changed?: boolean;
  hasMeta?: boolean;
  team?: { type: string } | null;
  subEventId?: string;
}): EventEntry => {
  const opts = {
    changed: true,
    hasMeta: true,
    team: { type: "M" },
    subEventId: SUBEVENT_UUID,
    ...overrides,
  };
  return {
    id: ENTRY_UUID,
    changed: jest.fn().mockReturnValue(opts.changed),
    getTeam: jest.fn().mockResolvedValue(opts.team),
    subEventId: opts.subEventId,
    meta: opts.hasMeta
      ? {
          competition: {
            players: [{ id: PLAYER_UUID, single: 8, double: 8, mix: 12 }],
            teamIndex: 0,
          },
        }
      : null,
  } as unknown as EventEntry;
};

const makeService = (tag: "success" | "failure" = "success") => ({
  calculateOne: jest.fn().mockResolvedValue(
    tag === "success"
      ? {
          _tag: "success",
          index: 64,
          resolvedPlayers: [{ id: PLAYER_UUID, single: 8, double: 8, mix: 12 }],
        }
      : {
          _tag: "failure",
          error: { code: "PLAYER_NOT_FOUND", message: "player missing" },
        }
  ),
});

describe("EventEntry.recalculateCompetitionIndex", () => {
  afterEach(() => {
    EventEntry.setIndexCalculationService(null as never);
    jest.restoreAllMocks();
  });

  it("skips when meta has not changed", async () => {
    const svc = makeService();
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance({ changed: false });

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    expect(svc.calculateOne).not.toHaveBeenCalled();
  });

  it("skips when meta has no competition block", async () => {
    const svc = makeService();
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance({ hasMeta: false });

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    expect(svc.calculateOne).not.toHaveBeenCalled();
  });

  it("skips when team cannot be resolved", async () => {
    const svc = makeService();
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance({ team: null });

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    expect(svc.calculateOne).not.toHaveBeenCalled();
  });

  it("throws when IndexCalculationService is not registered", async () => {
    const instance = makeInstance();

    await expect(
      EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions)
    ).rejects.toThrow("IndexCalculationService is not registered");
  });

  it("calls service.calculateOne once with correct shape on meta change", async () => {
    const svc = makeService();
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance();
    const tx = { id: "tx-1" };

    await EventEntry.recalculateCompetitionIndex(instance, {
      transaction: tx,
    } as unknown as SaveOptions);

    expect(svc.calculateOne).toHaveBeenCalledTimes(1);
    expect(svc.calculateOne).toHaveBeenCalledWith(
      {
        key: ENTRY_UUID,
        type: "M",
        // `season` intentionally omitted — the service derives it from
        // SubEventCompetition.eventCompetition when subEventCompetitionId is set.
        subEventCompetitionId: SUBEVENT_UUID,
        players: [{ id: PLAYER_UUID }],
      },
      { transaction: tx, caller: "EventEntry.recalculateCompetitionIndex" }
    );
  });

  // BAD-401 (S2-V18): a correction Badminton Vlaanderen made to a base
  // player's levels stays when the team changes later. Only players without
  // levels (a new base player, or -1 to force a recalculation) get them from
  // the enrollment ranking.
  it("keeps the levels of a player that already has them", async () => {
    const svc = {
      calculateOne: jest.fn().mockResolvedValue({
        _tag: "success",
        index: null,
        resolvedPlayers: [{ id: PLAYER_UUID, single: 4, double: 4, mix: 6 }],
      }),
    };
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance();

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    const player = instance.meta!.competition!.players![0];
    expect([player.single, player.double, player.mix]).toEqual([8, 8, 12]);
  });

  it("fills the levels of a player added without them", async () => {
    const svc = {
      calculateOne: jest.fn().mockResolvedValue({
        _tag: "success",
        index: null,
        resolvedPlayers: [{ id: PLAYER_UUID, single: 4, double: 4, mix: 6 }],
      }),
    };
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance();
    instance.meta!.competition!.players = [{ id: PLAYER_UUID, single: -1, double: -1, mix: -1 }];

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    const player = instance.meta!.competition!.players![0];
    expect([player.single, player.double, player.mix]).toEqual([4, 4, 6]);
  });

  it("fills only the missing disciplines of a player", async () => {
    const svc = {
      calculateOne: jest.fn().mockResolvedValue({
        _tag: "success",
        index: null,
        resolvedPlayers: [{ id: PLAYER_UUID, single: 4, double: 4, mix: 6 }],
      }),
    };
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance();
    instance.meta!.competition!.players = [{ id: PLAYER_UUID, single: 5, double: -1 }];

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    const player = instance.meta!.competition!.players![0];
    expect([player.single, player.double, player.mix]).toEqual([5, 4, 6]);
  });

  it("refreshes levels that came from the ranking", async () => {
    // Stored at enrollment before the May evaluation was synced.
    const svc = {
      calculateOne: jest.fn().mockResolvedValue({
        _tag: "success",
        index: null,
        resolvedPlayers: [{ id: PLAYER_UUID, single: 4, double: 4, mix: 6 }],
      }),
    };
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance();
    instance.meta!.competition!.players = [
      {
        id: PLAYER_UUID,
        single: 5,
        double: 5,
        mix: 7,
        levelSource: { single: "ranking", double: "ranking", mix: "ranking" },
      },
    ];

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    const player = instance.meta!.competition!.players![0];
    expect([player.single, player.double, player.mix]).toEqual([4, 4, 6]);
  });

  it("leaves a player without an id out of the lookup and keeps its levels", async () => {
    const svc = makeService();
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance();
    instance.meta!.competition!.players!.push({ single: 9, double: 9, mix: 9 });

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    expect(svc.calculateOne.mock.calls[0][0].players).toEqual([{ id: PLAYER_UUID }]);
    expect(instance.meta!.competition!.players![1]).toEqual({ single: 9, double: 9, mix: 9 });
  });

  it("calculates the team index from the levels it keeps", async () => {
    const ids = ["p1", "p2", "p3", "p4"];
    const svc = {
      calculateOne: jest.fn().mockResolvedValue({
        _tag: "success",
        index: 64,
        resolvedPlayers: ids.map((id) => ({ id, single: 8, double: 8, mix: 8 })),
      }),
    };
    EventEntry.setIndexCalculationService(svc);
    const instance = makeInstance();
    instance.meta!.competition!.players = [
      {
        id: "p1",
        single: 6,
        double: 6,
        mix: 6,
        levelSource: { single: "correction", double: "correction", mix: "correction" },
      },
      { id: "p2", single: -1, double: -1, mix: -1 },
      { id: "p3", single: -1, double: -1, mix: -1 },
      { id: "p4", single: -1, double: -1, mix: -1 },
    ];

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    // (6+6) + 3 × (8+8), not the service's 64 from the ranking alone.
    expect(instance.meta!.competition!.teamIndex).toBe(60);
  });

  it("has no team index with fewer than four base players", async () => {
    EventEntry.setIndexCalculationService(makeService("success"));
    const instance = makeInstance();

    await EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions);

    expect(instance.meta!.competition!.teamIndex).toBeUndefined();
  });

  it("throws when service returns a failure", async () => {
    EventEntry.setIndexCalculationService(makeService("failure"));
    const instance = makeInstance();

    await expect(
      EventEntry.recalculateCompetitionIndex(instance, {} as SaveOptions)
    ).rejects.toThrow("Index recalculation failed");
  });
});
