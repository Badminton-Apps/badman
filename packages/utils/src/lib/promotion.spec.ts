import { LevelType } from "./enums";
import { divisionsMoved, promotionFlags } from "./promotion";

/**
 * Promotion and relegation (C320 art. 31; BAD-403), with the answers of
 * Badminton Vlaanderen (2026-11-27):
 * - S2-V11: the commission sets the number of risers and fallers per series.
 * - S2-V12: a team moves at most one division up or down.
 */
describe("promotionFlags", () => {
  const flags = (size: number, risers?: number | null, fallers?: number | null) =>
    Array.from({ length: size }, (_, i) => promotionFlags(i + 1, size, risers, fallers));

  it("marks the first teams as risers and the last teams as fallers", () => {
    expect(flags(6, 1, 2)).toEqual([
      { riser: true, faller: false },
      { riser: false, faller: false },
      { riser: false, faller: false },
      { riser: false, faller: false },
      { riser: false, faller: true },
      { riser: false, faller: true },
    ]);
  });

  it("marks nobody when the counts are missing or zero", () => {
    expect(flags(3, undefined, null).some((f) => f.riser || f.faller)).toBe(false);
    expect(flags(3, 0, 0).some((f) => f.riser || f.faller)).toBe(false);
  });

  it("never marks a team as both riser and faller; rising wins", () => {
    expect(flags(2, 1, 2)).toEqual([
      { riser: true, faller: false },
      { riser: false, faller: true },
    ]);
  });
});

describe("divisionsMoved", () => {
  // Liga has three divisions, Antwerp provincial five.
  const liga = (level: number) => ({ type: LevelType.LIGA, level, lowestLevel: 3 });
  const prov = (level: number) => ({ type: LevelType.PROV, level, lowestLevel: 5 });

  it("counts divisions within one competition", () => {
    expect(divisionsMoved(prov(3), prov(2))).toBe(1);
    expect(divisionsMoved(prov(3), prov(1))).toBe(2);
    expect(divisionsMoved(prov(2), prov(3))).toBe(-1);
    expect(divisionsMoved(prov(2), prov(2))).toBe(0);
  });

  it("moves from 1e provinciale to the lowest Liga division in one step", () => {
    expect(divisionsMoved(prov(1), liga(3))).toBe(1);
    expect(divisionsMoved(prov(1), liga(2))).toBe(2);
    expect(divisionsMoved(prov(2), liga(3))).toBe(2);
  });

  it("moves from the lowest Liga division to 1e provinciale in one step", () => {
    expect(divisionsMoved(liga(3), prov(1))).toBe(-1);
    expect(divisionsMoved(liga(3), prov(2))).toBe(-2);
    expect(divisionsMoved(liga(2), prov(1))).toBe(-2);
  });

  it("counts a skipped competition as at least one division", () => {
    const national = { type: LevelType.NATIONAL, level: 1, lowestLevel: 1 };
    expect(divisionsMoved(prov(1), national)).toBeGreaterThanOrEqual(2);
    expect(divisionsMoved(national, prov(1))).toBeLessThanOrEqual(-2);
  });
});
