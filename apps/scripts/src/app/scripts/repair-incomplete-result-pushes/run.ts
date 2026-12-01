import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { RepairIncompleteResultPushesService } from "./repair-incomplete-result-pushes.service";

const REPAIR_MODES = ["list", "apply", "report"] as const;
type RepairMode = (typeof REPAIR_MODES)[number];

const isRepairMode = (mode: string | undefined): mode is RepairMode =>
  REPAIR_MODES.includes(mode as RepairMode);

/**
 * REPAIR_MODE=list   REPAIR_SEASON=2026 REPAIR_FILE=repair.json   read-only, writes the list
 * REPAIR_MODE=apply  REPAIR_FILE=repair.json REPAIR_APPROVED_BY="…" requests the pushes
 * REPAIR_MODE=report REPAIR_FILE=repair.json                        outcome per encounter
 */
export async function runRepairScript(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const logger = new Logger("RepairIncompleteResultPushes");
  // The database module drops and recreates every table in test mode, and this script is
  // pointed at production.
  if (env["NODE_ENV"] === "test") {
    throw new Error("Refusing to run with NODE_ENV=test: it would wipe the target database");
  }
  const mode = env["REPAIR_MODE"];
  const file = env["REPAIR_FILE"];
  if (!file || !isRepairMode(mode)) {
    throw new Error(`Set REPAIR_MODE (${REPAIR_MODES.join(" | ")}) and REPAIR_FILE`);
  }

  // Imported only after the checks above: loading the module already reads and validates config.
  const { RepairScriptModule } = await import("./repair-script.module");
  const app = await NestFactory.createApplicationContext(RepairScriptModule);
  try {
    const service = app.get(RepairIncompleteResultPushesService);
    if (mode === "list") {
      const season = Number(env["REPAIR_SEASON"]);
      if (!Number.isInteger(season)) throw new Error("Set REPAIR_SEASON, e.g. 2026");
      await service.writeList(file, season);
    } else if (mode === "apply") {
      await service.apply(file, env["REPAIR_APPROVED_BY"] ?? "");
    } else {
      await service.report(file);
    }
  } finally {
    logger.log("Closing");
    await app.close();
  }
}
