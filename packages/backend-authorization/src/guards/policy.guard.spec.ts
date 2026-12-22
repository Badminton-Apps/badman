import {
  ExecutionContext,
  ForbiddenException,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Authenticated, Authorize, LoggedIn, Public } from "../decorators/authorize.decorator";
import { Permission } from "../permissions";
import { clubClaim, globalClaim, Policy, PolicyContext } from "../policies";
import { PolicyGuard, POLICY_CACHE_KEY } from "./policy.guard";

type Request = Record<string, unknown>;

function player(permissions: string[]) {
  return {
    id: "player-1",
    sub: "auth0|1",
    hasAnyPermission: async (required: string[]) => required.some((p) => permissions.includes(p)),
  };
}

function graphqlContext(
  handler: object,
  cls: object,
  args: unknown,
  req: Request,
  field = "op",
  parentType = "Query"
) {
  const info = { path: { key: field, prev: undefined }, parentType: { name: parentType } };
  return {
    getType: () => "graphql",
    getHandler: () => handler,
    getClass: () => cls,
    getArgs: () => [undefined, args, { req }, info],
    getArgByIndex: (i: number) => [undefined, args, { req }, info][i],
    switchToHttp: () => ({ getRequest: () => undefined }),
  } as unknown as ExecutionContext;
}

function httpContext(handler: object, cls: object, req: Request) {
  return {
    getType: () => "http",
    getHandler: () => handler,
    getClass: () => cls,
    getArgs: () => [req],
    getArgByIndex: (i: number) => [req][i],
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

class Resolver {
  unmarked() {
    return true;
  }

  @Public()
  open() {
    return true;
  }

  @LoggedIn()
  own() {
    return true;
  }

  @Authenticated()
  claim() {
    return true;
  }

  @Authorize(
    globalClaim(Permission.EditAnyClub),
    clubClaim(Permission.EditClub, (args: { clubId: string }) => args.clubId)
  )
  updateClub() {
    return true;
  }
}

describe("PolicyGuard", () => {
  const guard = new PolicyGuard(new Reflector());

  /** A linked player comes with its token payload, as PermGuard sets both. */
  const run = (handler: keyof Resolver, user: unknown, args: unknown = {}) => {
    const sub = (user as { sub?: string } | undefined)?.sub;
    const req = { user, authPayload: sub ? { sub } : undefined };
    return guard.canActivate(graphqlContext(Resolver.prototype[handler], Resolver, args, req));
  };

  /** A valid token whose login has no player: PermGuard sets only the payload (BAD-471). */
  const runLogin = (handler: keyof Resolver, sub: string) =>
    guard.canActivate(
      graphqlContext(Resolver.prototype[handler], Resolver, {}, { authPayload: { sub } })
    );

  it("refuses a query without a marker (BAD-486)", async () => {
    await expect(run("unmarked", player(["edit-any:club"]))).rejects.toBeInstanceOf(
      ForbiddenException
    );
  });

  it("refuses a field resolver without a marker (BAD-486)", async () => {
    const req = { user: player([]), authPayload: { sub: "auth0|1" } };
    await expect(
      guard.canActivate(
        graphqlContext(Resolver.prototype.unmarked, Resolver, {}, req, "phone", "Team")
      )
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("checks a field resolver's marker like a query's", async () => {
    const field = (handler: keyof Resolver, user: unknown) =>
      guard.canActivate(
        graphqlContext(Resolver.prototype[handler], Resolver, {}, { user }, "phone", "Team")
      );

    await expect(field("open", undefined)).resolves.toBe(true);
    await expect(field("own", undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(field("own", player([]))).resolves.toBe(true);
  });

  it("refuses a mutation without a marker, also for a player", async () => {
    const req = { user: player(["edit-any:club"]), authPayload: { sub: "auth0|1" } };
    await expect(
      guard.canActivate(
        graphqlContext(Resolver.prototype.unmarked, Resolver, {}, req, "op", "Mutation")
      )
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("refuses a REST handler without a marker", async () => {
    await expect(
      guard.canActivate(httpContext(Resolver.prototype.unmarked, Resolver, {}))
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("logs the class and handler of an unmarked operation before refusing it", async () => {
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    await expect(
      guard.canActivate(httpContext(Resolver.prototype.unmarked, Resolver, {}))
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(error).toHaveBeenCalledWith(
      "Resolver.unmarked declares no authorization marker; refused"
    );
    error.mockRestore();
  });

  it("lets anyone call a public operation", async () => {
    await expect(run("open", undefined)).resolves.toBe(true);
  });

  it("refuses an anonymous caller on a logged-in operation", async () => {
    await expect(run("own", undefined)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses a login without a player on a logged-in operation", async () => {
    await expect(runLogin("own", "auth0|unknown")).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("lets a linked player call a logged-in operation", async () => {
    await expect(run("own", player([]))).resolves.toBe(true);
  });

  it("refuses an anonymous caller on an authenticated operation", async () => {
    await expect(run("claim", undefined)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(run("claim", {})).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("lets a login without a player call an authenticated operation", async () => {
    await expect(runLogin("claim", "auth0|new")).resolves.toBe(true);
    await expect(run("claim", player([]))).resolves.toBe(true);
  });

  it("refuses an anonymous caller on an authorized operation", async () => {
    await expect(run("updateClub", undefined, { clubId: "club-1" })).rejects.toBeInstanceOf(
      UnauthorizedException
    );
  });

  it("refuses a player for whom no policy passes, naming the policies", async () => {
    const error = await run("updateClub", player(["club-2_edit:club"]), {
      clubId: "club-1",
    }).catch((e) => e);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect(error.getResponse()).toEqual(
      expect.objectContaining({ policies: ["globalClaim(edit-any:club)", "clubClaim(edit:club)"] })
    );
  });

  it("lets a player through when one policy passes", async () => {
    await expect(
      run("updateClub", player(["club-1_edit:club"]), { clubId: "club-1" })
    ).resolves.toBe(true);
    await expect(run("updateClub", player(["edit-any:club"]), { clubId: "club-1" })).resolves.toBe(
      true
    );
  });

  it("passes REST params, query and body as args", async () => {
    const seen: unknown[] = [];
    const spy: Policy = {
      name: "spy",
      async can(context: PolicyContext) {
        seen.push(context.args);
        return true;
      },
    };
    class Controller {
      @Authorize(spy)
      upload() {
        return true;
      }
    }
    const req = {
      user: player([]),
      params: { id: "1" },
      query: { season: "2026" },
      body: { file: "x" },
    };

    await expect(
      guard.canActivate(httpContext(Controller.prototype.upload, Controller, req))
    ).resolves.toBe(true);
    expect(seen).toEqual([{ params: { id: "1" }, query: { season: "2026" }, body: { file: "x" } }]);
  });

  it("uses the method marker over the class marker", async () => {
    @Public()
    class Mixed {
      open() {
        return true;
      }

      @Authorize(globalClaim(Permission.EditAnyClub))
      closed() {
        return true;
      }
    }

    await expect(
      guard.canActivate(graphqlContext(Mixed.prototype.open, Mixed, {}, { user: undefined }))
    ).resolves.toBe(true);
    await expect(
      guard.canActivate(graphqlContext(Mixed.prototype.closed, Mixed, {}, { user: undefined }))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses an anonymous caller on a REST handler", async () => {
    class Controller {
      @Authorize(globalClaim(Permission.ExportTeamsCompetition))
      teams() {
        return true;
      }
    }

    await expect(
      guard.canActivate(httpContext(Controller.prototype.teams, Controller, {}))
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it("refuses when a policy throws, without trying the others", async () => {
    const tried: string[] = [];
    const broken: Policy = {
      name: "broken",
      async can() {
        tried.push("broken");
        throw new Error("lookup failed");
      },
    };
    const open: Policy = {
      name: "open",
      async can() {
        tried.push("open");
        return true;
      },
    };
    class Fragile {
      @Authorize(broken, open)
      act() {
        return true;
      }
    }

    await expect(
      guard.canActivate(graphqlContext(Fragile.prototype.act, Fragile, {}, { user: player([]) }))
    ).rejects.toThrow("lookup failed");
    expect(tried).toEqual(["broken"]);
  });

  it("shares one cache between the policies of one operation field", async () => {
    const caches: Map<string, unknown>[] = [];
    const first: Policy = {
      name: "first",
      async can(context: PolicyContext) {
        caches.push(context.loaded);
        context.loaded.set("Team:1", { id: "1" });
        return false;
      },
    };
    const second: Policy = {
      name: "second",
      async can(context: PolicyContext) {
        caches.push(context.loaded);
        return context.loaded.has("Team:1");
      },
    };
    class Other {
      @Authorize(first, second)
      act() {
        return true;
      }
    }
    const req: Request = { user: player([]) };

    await expect(
      guard.canActivate(graphqlContext(Other.prototype.act, Other, {}, req, "a"))
    ).resolves.toBe(true);
    expect(caches[0]).toBe(caches[1]);
    expect((req[POLICY_CACHE_KEY] as Map<string, unknown>).get("a")).toBe(caches[0]);
  });

  it("gives every operation field of a document its own cache", async () => {
    const caches: Map<string, unknown>[] = [];
    const record: Policy = {
      name: "record",
      async can(context: PolicyContext) {
        caches.push(context.loaded);
        return true;
      },
    };
    class Doc {
      @Authorize(record)
      act() {
        return true;
      }
    }
    const req: Request = { user: player([]) };

    await guard.canActivate(graphqlContext(Doc.prototype.act, Doc, {}, req, "first"));
    await guard.canActivate(graphqlContext(Doc.prototype.act, Doc, {}, req, "second"));

    expect(caches[0]).not.toBe(caches[1]);
  });

  it("gives a field resolver under a mutation a cache of its own", async () => {
    const caches: Map<string, unknown>[] = [];
    const record: Policy = {
      name: "record",
      async can(context: PolicyContext) {
        caches.push(context.loaded);
        return true;
      },
    };
    class Doc {
      @Authorize(record)
      act() {
        return true;
      }
    }
    const req: Request = { user: player([]) };
    const at = (path: object) => {
      const info = { path, parentType: { name: "Team" }, operation: { operation: "mutation" } };
      return {
        getType: () => "graphql",
        getHandler: () => Doc.prototype.act,
        getClass: () => Doc,
        getArgs: () => [undefined, {}, { req }, info],
        getArgByIndex: (i: number) => [undefined, {}, { req }, info][i],
        switchToHttp: () => ({ getRequest: () => undefined }),
      } as unknown as ExecutionContext;
    };

    await guard.canActivate(at({ key: "updateTeam", prev: undefined }));
    await guard.canActivate(at({ key: "club", prev: { key: "updateTeam", prev: undefined } }));

    expect(caches[1]).not.toBe(caches[0]);
  });

  it("gives a field resolver the cache of the root field it hangs under", async () => {
    const caches: Map<string, unknown>[] = [];
    const record: Policy = {
      name: "record",
      async can(context: PolicyContext) {
        caches.push(context.loaded);
        return true;
      },
    };
    class Doc {
      @Authorize(record)
      act() {
        return true;
      }
    }
    const req: Request = { user: player([]) };
    const nested = {
      getType: () => "graphql",
      getHandler: () => Doc.prototype.act,
      getClass: () => Doc,
      getArgs: () => [undefined, {}, { req }, nestedInfo],
      getArgByIndex: (i: number) => [undefined, {}, { req }, nestedInfo][i],
      switchToHttp: () => ({ getRequest: () => undefined }),
    } as unknown as ExecutionContext;
    const nestedInfo = {
      path: { key: "phone", prev: { key: 0, prev: { key: "teams", prev: undefined } } },
      parentType: { name: "Team" },
    };

    await guard.canActivate(graphqlContext(Doc.prototype.act, Doc, {}, req, "teams"));
    await guard.canActivate(nested);

    expect(caches[1]).toBe(caches[0]);
  });
});
