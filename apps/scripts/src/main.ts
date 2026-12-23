/**
 * This is not a production server yet!
 * This is only a minimal backend to get started.
 */

import { NestFactory } from "@nestjs/core";
import { ScriptModule } from "./app/app.module";
import { runRepairScript } from "./app/scripts/repair-incomplete-result-pushes/run";

async function bootstrap() {
  if (process.env["SCRIPT"] === "repair-incomplete-result-pushes") {
    await runRepairScript();
    return;
  }
  await NestFactory.createApplicationContext(ScriptModule);
}
bootstrap();

// write log to file
