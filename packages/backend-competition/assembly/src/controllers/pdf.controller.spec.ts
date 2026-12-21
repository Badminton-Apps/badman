import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";
import { Player } from "@badman/backend-database";
import { SubEventTypeEnum } from "@badman/utils";
import { AssemblyValidationData } from "../models";
import { AssemblyController } from "./pdf.controller";

/**
 * The player rows of the line-up PDF (BAD-407, A4): the "Klas." column shows
 * the levels on the playing date, the sum and highest level the May levels
 * the titular index uses; both with the C700 fallback (BAD-408).
 */
type Row = {
  rankingLastPlace: { single: number; double: number; mix: number };
  sum: number;
  highest: number;
};
type Internals = {
  _processPlayer: (
    data: AssemblyValidationData,
    indexed: string[],
    based: string[],
    player?: Player
  ) => Row | undefined;
};

const controller = new AssemblyController(
  {} as never,
  {} as never,
  {} as never
) as unknown as Internals;

const player = (mayPlace?: Record<string, number | null>) =>
  ({
    id: "p1",
    rankingPlaces: mayPlace ? [mayPlace] : [],
    toJSON: () => ({ id: "p1" }),
  }) as unknown as Player;

const data = (type: SubEventTypeEnum, orderLevels = new Map()) =>
  ({
    type,
    system: { amountOfLevels: 12, maxDiffLevels: 2 },
    meta: { competition: { players: [] } },
    teamPlayers: [],
    orderLevels,
  }) as unknown as AssemblyValidationData;

describe("AssemblyController PDF rows (BAD-407)", () => {
  it("shows the playing-date levels and sums the May levels", () => {
    const row = controller._processPlayer(
      data(SubEventTypeEnum.MX, new Map([["p1", { single: 5, double: 6, mix: 7 }]])),
      [],
      [],
      player({ single: 6, double: null, mix: 9 })
    );

    expect(row?.rankingLastPlace).toEqual({ single: 5, double: 6, mix: 7 });
    // May 6/-/9 becomes 6/8/8.
    expect(row?.sum).toBe(6 + 8 + 8);
    expect(row?.highest).toBe(6);
  });

  it("leaves mixed out of a men's team and uses 12 without any ranking", () => {
    const row = controller._processPlayer(data(SubEventTypeEnum.M), [], [], player());

    expect(row?.rankingLastPlace).toEqual({ single: 12, double: 12, mix: 12 });
    expect(row?.sum).toBe(24);
    expect(row?.highest).toBe(12);
  });
});

describe("AssemblyController — declared authorization (BAD-468)", () => {
  it("teamAssembly needs a logged-in player", async () => {
    await expect(
      authorizationOutcome(AssemblyController, "teamAssembly", { http: true })
    ).resolves.toBe("UNAUTHENTICATED");
    await expect(
      authorizationOutcome(AssemblyController, "teamAssembly", { http: true, user: testPlayer([]) })
    ).resolves.toBe("allowed");
  });
});
