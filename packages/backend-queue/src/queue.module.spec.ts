import { ConfigService } from "@nestjs/config";
import { ConfigType } from "@badman/utils";
import { DEFAULT_JOB_OPTIONS } from "./job-policy";
import { bullOptions } from "./queue.module";

const config = (values: Record<string, unknown> = {}) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService<ConfigType>;

describe("bullOptions", () => {
  it("gives every queue the default retry and retention policy (spec 041, FR-031)", () => {
    expect(bullOptions(config()).defaultJobOptions).toEqual({
      ...DEFAULT_JOB_OPTIONS,
      timeout: 30 * 60 * 1000,
    });
  });

  it("keeps the job timeout from the env", () => {
    expect(bullOptions(config({ QUEUE_JOB_TIMEOUT_MS: 1000 })).defaultJobOptions?.timeout).toBe(
      1000
    );
  });
});
