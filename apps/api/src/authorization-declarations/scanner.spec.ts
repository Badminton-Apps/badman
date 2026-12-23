import { scanSource } from "./scanner";

const NEST = `
import { Controller, Get, Head, Post, Sse } from "@nestjs/common";
import { Mutation, Query, ResolveField, Resolver } from "@nestjs/graphql";
import { AllowAnonymous, Authenticated, Authorize, LoggedIn, Public, globalClaim, Permission } from "@badman/backend-authorization";
`;

describe("declaration scanner", () => {
  it("reports mutations, queries and field resolvers with and without a marker", () => {
    const operations = scanSource(
      "packages/x/club.resolver.ts",
      `${NEST}
      @Resolver(() => Club)
      export class ClubResolver {
        @Query(() => Club)
        club() {}

        @Mutation(() => Club)
        updateClub() {}

        @Authorize(globalClaim(Permission.EditAnyClub))
        @Mutation(() => Club)
        removeClub() {}

        @ResolveField(() => String)
        name() {}
      }
      `
    );

    expect(operations).toEqual([
      {
        key: "packages/x/club.resolver.ts#ClubResolver.club",
        kind: "query",
        marked: false,
        allowAnonymous: false,
      },
      {
        key: "packages/x/club.resolver.ts#ClubResolver.updateClub",
        kind: "mutation",
        marked: false,
        allowAnonymous: false,
      },
      {
        key: "packages/x/club.resolver.ts#ClubResolver.removeClub",
        kind: "mutation",
        marked: true,
        marker: "Authorize",
        allowAnonymous: false,
      },
      {
        key: "packages/x/club.resolver.ts#ClubResolver.name",
        kind: "field",
        marked: false,
        allowAnonymous: false,
      },
    ]);
  });

  it("takes the marker of a query or field resolver from the method", () => {
    const operations = scanSource(
      "packages/x/team.resolver.ts",
      `${NEST}
      @Resolver(() => Team)
      export class TeamResolver {
        @Public()
        @Query(() => Team)
        team() {}

        @LoggedIn()
        @ResolveField(() => String)
        phone() {}
      }
      `
    );

    expect(operations.map(({ kind, marker }) => ({ kind, marker }))).toEqual([
      { kind: "query", marker: "Public" },
      { kind: "field", marker: "LoggedIn" },
    ]);
  });

  it("does not take a REST @Query parameter decorator for a GraphQL query", () => {
    const operations = scanSource(
      "apps/api/x.controller.ts",
      `
      import { Controller, Get, Query } from "@nestjs/common";
      import { Public } from "@badman/backend-authorization";
      @Controller("x")
      export class XController {
        @Public()
        @Get()
        list(@Query("season") season: string) {}
      }
      `
    );

    expect(operations.map((o) => o.kind)).toEqual(["rest"]);
  });

  it("reports REST handlers, including HEAD and SSE, only inside a controller", () => {
    const operations = scanSource(
      "apps/api/export.controller.ts",
      `${NEST}
      @Controller({ path: "export" })
      export class ExportController {
        @Get("teams")
        teams() {}

        @LoggedIn()
        @Post("upload")
        upload() {}

        @Head("ping")
        ping() {}

        @Sse("events")
        events() {}
      }

      export class NotAController {
        @Get("x")
        x() {}
      }
      `
    );

    expect(operations.map((o) => [o.key.split("#")[1], o.kind, o.marked])).toEqual([
      ["ExportController.teams", "rest", false],
      ["ExportController.upload", "rest", true],
      ["ExportController.ping", "rest", false],
      ["ExportController.events", "rest", false],
    ]);
  });

  it("uses the method marker over the class marker", () => {
    const operations = scanSource(
      "apps/api/health.controller.ts",
      `${NEST}
      @Public()
      @Controller("health")
      export class HealthController {
        @Get()
        check() {}

        @LoggedIn()
        @Get("me")
        me() {}

        @Authenticated()
        @Post("claim")
        claim() {}
      }
      `
    );

    expect(operations.map((o) => [o.key.split("#")[1], o.marker])).toEqual([
      ["HealthController.check", "Public"],
      ["HealthController.me", "LoggedIn"],
      ["HealthController.claim", "Authenticated"],
    ]);
  });

  it("follows aliased and namespace imports", () => {
    const operations = scanSource(
      "packages/x/aliased.ts",
      `
      import * as common from "@nestjs/common";
      import { Mutation as GqlMutation } from "@nestjs/graphql";
      import { Public as Open } from "@badman/backend-authorization";

      export class AliasedResolver {
        @GqlMutation(() => Boolean)
        @Open()
        run() {}
      }

      @common.Controller("a")
      export class AliasedController {
        @common.Post()
        write() {}
      }
      `
    );

    expect(operations.map((o) => [o.key.split("#")[1], o.kind, o.marked])).toEqual([
      ["AliasedResolver.run", "mutation", true],
      ["AliasedController.write", "rest", false],
    ]);
  });

  it("does not count a look-alike marker from another module", () => {
    const operations = scanSource(
      "packages/x/lookalike.ts",
      `
      import { Mutation } from "@nestjs/graphql";
      import { Public } from "./somewhere-else";

      export class LookalikeResolver {
        @Public()
        @Mutation(() => Boolean)
        run() {}
      }
      `
    );

    expect(operations[0]).toMatchObject({ marked: false });
  });

  it("notes @AllowAnonymous on the method or the class", () => {
    const operations = scanSource(
      "apps/api/app.controller.ts",
      `${NEST}
      @Controller()
      export class AppController {
        @AllowAnonymous()
        @Get("version")
        version() {}

        @Get("other")
        other() {}
      }
      `
    );

    expect(operations.map((o) => o.allowAnonymous)).toEqual([true, false]);
  });
});
