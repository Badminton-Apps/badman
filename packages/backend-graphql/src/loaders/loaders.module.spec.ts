import "reflect-metadata";
import { MODULE_METADATA } from "@nestjs/common/constants";
import { CompetitionResolverModule } from "../resolvers/event/competition.module";
import { EventResolverModule } from "../resolvers/event/event.module";
import { LoadersModule } from "./loaders.module";
import { SubEventCompetitionLoaderService } from "./sub-event-competition-loader.service";
import { TeamLoaderService } from "./team-loader.service";

/**
 * Nest creates a request-scoped provider once per module that lists it, so a
 * loader that two modules list gets two instances, and two caches, per request
 * (BAD-415). The loaders that several resolver modules use live in
 * LoadersModule only.
 */
describe("LoadersModule", () => {
  const metadata = (module: object, key: string): unknown[] =>
    Reflect.getMetadata(key, module) ?? [];

  const shared = [TeamLoaderService, SubEventCompetitionLoaderService];

  it.each(shared)("provides and exports %p", (loader) => {
    expect(metadata(LoadersModule, MODULE_METADATA.PROVIDERS)).toContain(loader);
    expect(metadata(LoadersModule, MODULE_METADATA.EXPORTS)).toContain(loader);
  });

  it.each([CompetitionResolverModule, EventResolverModule])(
    "%p gets the shared loaders from LoadersModule instead of providing its own",
    (module) => {
      const providers = metadata(module, MODULE_METADATA.PROVIDERS);
      for (const loader of shared) {
        expect(providers).not.toContain(loader);
      }
      expect(metadata(module, MODULE_METADATA.IMPORTS)).toContain(LoadersModule);
    }
  );
});
