import { basePlayerIds } from "./entry-base-players";

describe("basePlayerIds", () => {
  it("returns the ids of the entry's base players, in order", () => {
    expect(
      basePlayerIds({
        meta: { competition: { players: [{ id: "p-1" }, { id: "p-2" }] } },
      } as never)
    ).toEqual(["p-1", "p-2"]);
  });

  it("skips base players without an id", () => {
    expect(
      basePlayerIds({
        meta: { competition: { players: [{ id: "p-1" }, {}, { id: "" }] } },
      } as never)
    ).toEqual(["p-1"]);
  });

  it("returns an empty list without an entry, meta or players", () => {
    expect(basePlayerIds(undefined)).toEqual([]);
    expect(basePlayerIds(null)).toEqual([]);
    expect(basePlayerIds({ meta: undefined } as never)).toEqual([]);
    expect(basePlayerIds({ meta: { competition: {} } } as never)).toEqual([]);
  });
});
