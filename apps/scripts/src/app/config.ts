import { join } from "path";
import { configSchema, load } from "@badman/utils";
import { ConfigModule } from "@nestjs/config";

export const ScriptConfigModule = ConfigModule.forRoot({
  cache: true,
  // Resolve .env at the workspace root via an absolute path: this file
  // compiles to <app>/dist/app/, and `turbo run dev` runs apps with the
  // package dir (not the workspace root) as cwd, so the default
  // cwd-relative lookup misses the root .env.
  envFilePath: join(__dirname, "..", "..", "..", "..", ".env"),
  validationSchema: configSchema,
  load: [load],
});
