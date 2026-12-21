import { LevelType } from "../enums";
import { isFirstHigher, sortSubEventOrder } from "./sub-event-order";

/**
 * Division order across national, Liga and provincial competition (C320 art.
 * 22§3). National divisions have no level in Badman (BAD-404).
 */
describe("isFirstHigher", () => {
  const division = (type: LevelType | undefined, level?: number | null) => ({
    eventCompetition: { type },
    level: level ?? undefined,
  });
  const national = division(LevelType.NATIONAL, null);
  const liga1 = division(LevelType.LIGA, 1);
  const liga2 = division(LevelType.LIGA, 2);
  const prov1 = division(LevelType.PROV, 1);

  it("compares levels within one competition", () => {
    expect(isFirstHigher(liga1, liga2)).toBe("better");
    expect(isFirstHigher(liga2, liga1)).toBe("lower");
    expect(isFirstHigher(liga1, liga1)).toBe("same");
  });

  it("puts a higher competition above a lower one, whatever the levels", () => {
    expect(isFirstHigher(liga2, prov1)).toBe("better");
    expect(isFirstHigher(prov1, liga2)).toBe("lower");
  });

  it("puts a national division without a level above Liga and provincial", () => {
    expect(isFirstHigher(national, liga1)).toBe("better");
    expect(isFirstHigher(prov1, national)).toBe("lower");
  });

  it("calls two divisions without a level in one competition the same", () => {
    expect(isFirstHigher(national, national)).toBe("same");
  });

  it("calls divisions it cannot compare the same", () => {
    expect(isFirstHigher(division(undefined, 1), liga1)).toBe("same");
    expect(isFirstHigher(undefined, liga1)).toBe("same");
    expect(isFirstHigher(division(LevelType.LIGA, null), liga1)).toBe("same");
  });

  it("sorts national first", () => {
    expect([prov1, liga2, national, liga1].sort(sortSubEventOrder)).toEqual([
      national,
      liga1,
      liga2,
      prov1,
    ]);
  });
});
