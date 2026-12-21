import { LevelType, SubEventTypeEnum } from "@badman/utils";
import { isLowestProvincialDivision } from "../draw";

/**
 * The lowest division of a provincial competition has no fallers (C320 art.
 * 31§3; Badminton Vlaanderen, BAD-403, S2-V11), so a new draw there starts
 * with none.
 */
describe("isLowestProvincialDivision", () => {
  const M = SubEventTypeEnum.M;
  const F = SubEventTypeEnum.F;
  // Provinciale heren with five divisions, dames with three.
  const subEvents = [
    ...[1, 2, 3, 4, 5].map((level) => ({ eventType: M, level })),
    ...[1, 2, 3].map((level) => ({ eventType: F, level })),
  ];

  it("is true for the lowest provincial division of the same kind of team", () => {
    expect(isLowestProvincialDivision(LevelType.PROV, { eventType: M, level: 5 }, subEvents)).toBe(
      true
    );
    expect(isLowestProvincialDivision(LevelType.PROV, { eventType: F, level: 3 }, subEvents)).toBe(
      true
    );
  });

  it("is false for the other provincial divisions", () => {
    expect(isLowestProvincialDivision(LevelType.PROV, { eventType: M, level: 3 }, subEvents)).toBe(
      false
    );
  });

  it("is false for the lowest Liga division: its fallers go to 1e provinciale", () => {
    expect(isLowestProvincialDivision(LevelType.LIGA, { eventType: M, level: 5 }, subEvents)).toBe(
      false
    );
  });

  it("is false without a level or a competition type", () => {
    expect(
      isLowestProvincialDivision(LevelType.PROV, { eventType: M, level: undefined }, subEvents)
    ).toBe(false);
    expect(isLowestProvincialDivision(undefined, { eventType: M, level: 5 }, subEvents)).toBe(
      false
    );
  });
});
