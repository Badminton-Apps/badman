import "reflect-metadata";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from ".";
import { normaliseLoginSub, Player } from "./player.model";

describe("normaliseLoginSub", () => {
  it.each([
    [undefined, null],
    [null, null],
    ["", null],
    ["   ", null],
    ["N/A", null],
    [" n/a ", null],
    [" auth0|123 ", "auth0|123"],
  ])("%p becomes %p", (input, expected) => {
    expect(normaliseLoginSub(input as string | null | undefined)).toBe(expected);
  });
});

describe("Player sub placeholders (BAD-468)", () => {
  let sequelize: Sequelize;

  beforeAll(async () => {
    const models = Object.values(sequelizeModels).filter(
      (m) => typeof m === "function" && m.prototype instanceof Model
    ) as ModelCtor[];
    sequelize = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false, models });
    await sequelize.sync({ force: true });
  });

  afterAll(() => sequelize.close());

  it("stores placeholders as NULL, so several unlinked profiles pass the unique index", async () => {
    const a = await Player.create({ firstName: "A", lastName: "One", memberId: "m-1", sub: "N/A" });
    const b = await Player.create({ firstName: "B", lastName: "Two", memberId: "m-2", sub: "" });
    await b.update({ sub: "N/A" });

    await a.reload();
    await b.reload();
    expect(a.sub).toBeNull();
    expect(b.sub).toBeNull();
  });

  it("still refuses one login on two profiles", async () => {
    await Player.create({ firstName: "C", lastName: "Three", memberId: "m-3", sub: "auth0|x" });

    await expect(
      Player.create({ firstName: "D", lastName: "Four", memberId: "m-4", sub: " auth0|x " })
    ).rejects.toThrow();
  });
});
