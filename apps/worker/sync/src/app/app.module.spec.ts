import { FailedJobReporter } from "@badman/backend-queue";
import { DynamicModule, Type } from "@nestjs/common";
import { MODULE_METADATA } from "@nestjs/common/constants";

// Importing the module runs ConfigModule.forRoot, which validates the env; CI has no .env file.
const REQUIRED_ENV = {
  CLIENT_URL: "http://localhost:3000",
  AUTH0_ISSUER_URL: "https://auth.example.test",
  AUTH0_AUDIENCE: "test-audience",
  VR_API: "http://localhost:4000",
};

/** The key `@Processor` stores its queue options under (@nestjs/bull, bull.constants). */
const BULL_MODULE_QUEUE = "bull:module_queue";

const isDynamic = (ref: unknown): ref is DynamicModule =>
  typeof ref === "object" && ref !== null && "module" in ref;

/** Every provider class a module registers, also through the modules it imports. */
async function providerClasses(root: unknown, seen = new Set<unknown>()): Promise<Type[]> {
  const ref: unknown = await root;
  if (!ref || seen.has(ref) || (typeof ref !== "function" && !isDynamic(ref))) return [];
  seen.add(ref);

  const moduleClass = isDynamic(ref) ? ref.module : (ref as Type);
  const imports = [
    ...(Reflect.getMetadata(MODULE_METADATA.IMPORTS, moduleClass) ?? []),
    ...(isDynamic(ref) ? (ref.imports ?? []) : []),
  ];
  const providers = [
    ...(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, moduleClass) ?? []),
    ...(isDynamic(ref) ? (ref.providers ?? []) : []),
  ].filter((provider): provider is Type => typeof provider === "function");

  const imported: Type[] = [];
  for (const child of imports) imported.push(...(await providerClasses(child, seen)));
  return [...new Set([...providers, ...imported])];
}

describe("WorkerSyncModule", () => {
  beforeAll(() => {
    for (const [key, value] of Object.entries(REQUIRED_ENV)) {
      process.env[key] ||= value;
    }
  });

  // Every class that extends FailedJobReporter adds its own `failed` listener, so a second one on
  // the same queue would report each failure twice (spec 041, FR-032).
  it("has one reporter of failed jobs per queue", async () => {
    const { WorkerSyncModule } = await import("./app.module");

    const reporters = (await providerClasses(WorkerSyncModule))
      .filter((provider) => provider.prototype instanceof FailedJobReporter)
      .map((provider) => ({
        queue: (Reflect.getMetadata(BULL_MODULE_QUEUE, provider) as { name?: string })?.name,
        reporter: provider.name,
      }));

    expect(reporters).toEqual([{ queue: "sync", reporter: "GlobalConsumer" }]);
  });
});
