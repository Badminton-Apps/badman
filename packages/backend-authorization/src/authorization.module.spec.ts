import { APP_GUARD } from "@nestjs/core";
import { AuthorizationModule } from "./authorization.module";
import { PermGuard } from "./decorators";
import { PolicyGuard } from "./guards";

describe("AuthorizationModule", () => {
  it("registers PermGuard before PolicyGuard", () => {
    // Nest runs global guards in registration order. PolicyGuard needs the
    // player PermGuard puts on the request; swapped, every marked operation refuses.
    const providers = Reflect.getMetadata("providers", AuthorizationModule) as {
      provide?: unknown;
      useClass?: unknown;
    }[];
    const guards = providers.filter((p) => p.provide === APP_GUARD).map((p) => p.useClass);

    expect(guards).toEqual([PermGuard, PolicyGuard]);
  });
});
