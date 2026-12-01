import { NestFactory } from "@nestjs/core";
import { runRepairScript } from "./run";

describe("runRepairScript", () => {
  afterEach(() => jest.restoreAllMocks());

  it("refuses to start in test mode, before touching the database", async () => {
    const create = jest.spyOn(NestFactory, "createApplicationContext");

    await expect(
      runRepairScript({ NODE_ENV: "test", REPAIR_MODE: "list", REPAIR_FILE: "x.json" })
    ).rejects.toThrow(/NODE_ENV=test/);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([undefined, "dry-run"])("refuses an unknown mode %s", async (mode) => {
    const create = jest.spyOn(NestFactory, "createApplicationContext");

    await expect(
      runRepairScript({ NODE_ENV: "development", REPAIR_MODE: mode, REPAIR_FILE: "x.json" })
    ).rejects.toThrow(/REPAIR_MODE \(list \| apply \| report\)/);
    expect(create).not.toHaveBeenCalled();
  });
});
