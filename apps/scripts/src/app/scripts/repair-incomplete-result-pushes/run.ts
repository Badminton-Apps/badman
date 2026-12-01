import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { RepairIncompleteResultPushesService } from "./repair-incomplete-result-pushes.service";
import { RepairScriptModule } from "./repair-script.module";

/**
 * REPAIR_MODE=list   REPAIR_SEASON=2026 REPAIR_FILE=repair.json   read-only, writes the list
 * REPAIR_MODE=apply  REPAIR_FILE=repair.json REPAIR_APPROVED_BY="…" requests the pushes
 * REPAIR_MODE=report REPAIR_FILE=repair.json                        outcome per encounter
 */
export async function runRepairScript(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const logger = new Logger("RepairIncompleteResultPushes");
  const mode = env["REPAIR_MODE"];
  const file = env["REPAIR_FILE"];
  if (!file || !["list", "apply", "report"].includes(mode ?? "")) {
    throw new Error("Set REPAIR_MODE (list | apply | report) and REPAIR_FILE");
  }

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
