import { Op } from "sequelize";
import { queryFixer } from "./queryFixer";

describe("queryFixer", () => {
  it("passes null and undefined through", () => {
    expect(queryFixer(null)).toBeNull();
    expect(queryFixer(undefined)).toBeUndefined();
  });

  it("rewrites operator keys to Op symbols, also in nested values", () => {
    const where = queryFixer({
      $or: [{ name: { $iLike: "%smash%" } }, { clubId: { $in: [1, 2] } }],
    });

    expect(where).toEqual({
      [Op.or]: [{ name: { [Op.iLike]: "%smash%" } }, { clubId: { [Op.in]: [1, 2] } }],
    });
    expect(where).not.toHaveProperty("$or");
  });

  it("leaves plain fields alone", () => {
    expect(queryFixer({ season: 2026, name: "Smash" })).toEqual({ season: 2026, name: "Smash" });
  });
});
