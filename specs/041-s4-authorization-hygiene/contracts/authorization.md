# Contract: Declaring and Enforcing Authorization

**Audience**: backend developers adding or changing a mutation, query or REST route.
**Spec**: FR-001 to FR-008 (with FR-001a for reads), FR-016 to FR-020 | **Research**: R1 to R4, R9, R20

## Markers

Every GraphQL mutation, query and field resolver, and every REST route, carries one of these, on the method or on its class (reads since BAD-486). A method marker replaces the class marker; two markers on the same method or class fail when the module loads. `@AllowAnonymous()` skips token validation, so it never goes with `@Authenticated`, `@LoggedIn` or `@Authorize` (the declaration test checks this); `@Public` routes still reject an invalid token.

| Marker | Meaning |
| --- | --- |
| `@Public()` | Anyone, including anonymous callers. Use only for data that is public under C320 (calendar, standings, results) or for technical routes (health, version). |
| `@Authenticated()` | Any caller with a valid login, linked to a player or not. Only for linking a login to a player (`claimAccount`); inject the login with `@Login()`. |
| `@LoggedIn()` | Any caller linked to a player. Use when the operation touches only the caller's own rows (own notifications, own push subscription), or returns data any member may see but anonymous callers may not (the team assembly PDF). |
| `@Authorize(...policies)` | Passes when at least one policy passes. |

**`@LoggedIn()` with the permission decided inside (`holds()`):** when who may call depends on data the operation loads itself (the side of an encounter, the edit window, the game leader), or when a documented error contract must come before the permission error (`CLUB_NOT_FOUND` before `PERMISSION_DENIED`), the operation is `@LoggedIn()` and checks the permission inside with `holds(user, ...grants)`, which takes the same catalog constants as the policies (`Permission.X`, `forClub(clubId, p)`, `forLink(linkId, p)`). The operations that do this are listed in tasks.md (T045). Prefer `@Authorize` when the scope can be read from the arguments.

**Reads (FR-001a, BAD-486):** a query or field resolver without a marker is refused, like a mutation. Public data (competitions, draws, encounters with date, place and score, played games, standings, rankings, clubs, teams, locations, FAQ) is `@Public()`. A read that returns non-public data gets `@Authorize` or `@LoggedIn`. There is no exemption for field resolvers that only pass on data of their parent: every resolver method declares its marker.

- **Field resolvers are guarded:** the GraphQL module sets `fieldResolverEnhancers: ["guards"]`, so `PolicyGuard` checks a field resolver's marker on every call. `PermGuard` does its work once per request and returns at once on later calls. Measured cost: about 4 µs per field resolver call.
- **Refusing a field is an error:** a `@LoggedIn` or `@Authorize` field resolver gives the refused caller an error for that field (a nullable field becomes `null`, a non-null field nulls its parent). To hide a value without an error, keep the field `@Public()` and hide the value inside: field middleware such as `playerAccountField`, or the resolver itself. Protected player fields (FR-009) and line-ups of encounters not yet played (FR-040) work this way.
- **What a field policy sees:** only the field's own args, never the parent. A scoped check on a field (`clubClaim`, `teamClaim`, `selfPlayer` with a `scopeOf`) has no id to read and refuses everyone, so scoped checks on fields stay inside the resolver with `holds(user, ...)`. On fields, use `@Public()`, `@LoggedIn()` or `globalClaim(...)`.
- **Scope cache:** under a query, a field resolver's policies share the cache of the root field the field hangs under. Under a mutation, a field resolver runs after the write and gets a cache of its own.
- **`@AllowAnonymous()` is for REST routes only:** it skips the token check for its own handler, but the field resolvers below a GraphQL operation would still check the token. The declaration test refuses it on GraphQL operations.

## Policies

```ts
@Authorize(
  globalClaim(Permission.EditAnyClub),
  clubClaim(Permission.EditClub, (args) => args.data.id), // the club being updated
)
@Mutation(() => Club)
async updateClub(@User() user: Player, @Args("data") data: ClubUpdateInput) { … }
```

| Helper | Grants when the user holds |
| --- | --- |
| `globalClaim(p)` | `p` |
| `clubClaim(p, scopeOf)` | `<clubId>_p` for the club `scopeOf` returns. The bare `p` does not count: a club claim held directly is not a right on every club. Add `globalClaim(...)` when a global claim should pass too. |
| `teamClaim(p, scopeOf)` | `<clubId>_p` for the team's club (team claims sit in club roles) |
| `competitionClaim(p, scopeOf)` (slice 13) | `p`, `<eventId>_p` or `<provinceId>_p` for the competition the entity belongs to; a competition without a province only accepts `p` |
| `provinceClaim(p, scopeOf)` (slice 13) | `p` or `<provinceId>_p` |
| `selfPlayer(scopeOf)` | the caller is the player `scopeOf` returns |
| named policies | rules beyond a claim, e.g. `encounterTeamCaptain`, `gameLeaderInWindow`, `clubAdminOfPlayer` |

- **Scope comes from the target:** `scopeOf` derives the scope from the entity the operation changes: its id, or a lookup of that entity (a team's club, an encounter's competition). It never trusts a scope field the client sends next to it, such as a `clubId` in an update input; a different scope is a separate operation with its own policy (slice 3). Where an update input keeps such a field because the frontend sends it back with every save, the resolver checks it only when the value changes and applies the stricter policy then (for example a team's `clubId` only for `edit-any:club`; contracts/graphql-changes.md). Policies see the raw GraphQL args, before pipes run.
- **Scope loaders:** `scopeOf(args, ctx)` may return an id or a promise. Loaders that read an entity put it in `ctx.loaded`, a cache per operation field: each root field of a GraphQL document gets its own, so a second mutation is never checked against an entity the first one loaded. Use cached entities for checks only, not for writes inside the resolver's transaction.
- **Uploads:** guards run before interceptors, so on multipart routes the body is still empty when policies run. Scope those routes by params or query.
- **Constants only (from slice 6, BAD-474):** policy helpers and `holds()` only take `Permission` constants from `@badman/backend-authorization` (defined in `@badman/utils`); a string or a claim of the wrong type throws when the policy is built.
- **Location:** named policies live next to the domain they protect, for example `packages/backend-graphql/src/resolvers/event/competition/policies/`. They must be pure functions of user, args and loaded entities, with unit tests.

## Outcomes

| Caller | Policy result | Response |
| --- | --- | --- |
| No token, or an invalid one | — | `UNAUTHENTICATED` (GraphQL) / 401 (REST) |
| Valid token, not linked to a player, operation not `@Public` | — | `UNAUTHENTICATED`, except `claimAccount` |
| Linked player | none passes | `PERMISSION_DENIED` (`extensions.policies` names the refused policies) / 403 |
| Linked player | one passes | resolver runs |
| Anonymous on `@Authorize` | — | `UNAUTHENTICATED`, in every environment |

## Error formatting

All GraphQL errors pass through one `formatError`:

| Thrown | Client receives |
| --- | --- |
| `GraphQLError` with a registry code | Unchanged, payload included; an `INTERNAL_ERROR` the resolver threw itself also gets `extensions.requestId`, and on staging and production the message "Something went wrong" (the resolver logged the cause, so it is not logged again) |
| `UnauthorizedException` | `UNAUTHENTICATED` |
| `ForbiddenException` | `PERMISSION_DENIED` |
| `NotFoundException` | `NOT_FOUND` (new registry code) |
| `BadRequestException`, other 4xx | `BAD_USER_INPUT` (validation messages joined with `; `); a 429 is `RATE_LIMITED` |
| `GraphQLError` with any other code set by the thrower (domain codes, Apollo request errors) | Unchanged |
| A 5xx `HttpException` | `INTERNAL_ERROR` with `extensions.requestId`, logged but not sent to Sentry. It keeps its message in every environment: the code chose it (e.g. "CP export is not configured"), and no exception message carries a caught error's text (BAD-477). |
| Anything else | `INTERNAL_ERROR`. The original is logged once and sent to Sentry, both by `formatError` (field resolver errors skip the exception filter; Sentry ignores an error the filter already sent). Nest's `originalError` and `status` extensions are dropped. On staging and production the message is replaced by "Something went wrong" (`hideInternalMessages`, BAD-477); a local API keeps the real message for developers. `extensions.requestId` carries the request id, also returned in the `x-request-id` response header, so a report can be found in the logs. |

REST uses the same mapping in the API's exception filter: body `{ statusCode, code, message, requestId }`, plus `policies` on a refusal, and "Internal server error" for unclassified errors. A status below 400 (e.g. 202 "still generating") passes through without a code. An `HttpException` keeps its message whatever its status. Another error that carries a `statusCode` and a `message` (from Fastify or a library) keeps its message below 500; from 500 up it gets "Internal server error" on staging and production, and a local API keeps the real message (BAD-477).

Why `requestId` sits on every REST error but only on GraphQL `INTERNAL_ERROR`: a REST response holds one error, so its body can carry the id at no cost, the same id the `x-request-id` header carries. A GraphQL response can hold several errors, and the `extensions` of each classified code are a documented payload clients pin their behaviour to; adding the id there would change every payload for no use, since a classified error is an expected outcome the client handles itself. Only an unexpected failure needs the id to be traced in the logs. Every GraphQL response still carries the id in its `x-request-id` header.

## Request limits (BAD-487)

Two refusals happen before any resolver or handler runs, so no marker or policy is involved:

| Refusal | Status | Client receives |
| --- | --- | --- |
| GraphQL query nested deeper than `GRAPHQL_MAX_DEPTH`, or costing more than `GRAPHQL_MAX_COST` | 400 | `QUERY_TOO_COMPLEX`, `extensions { limit: "depth" \| "cost", max, actual }` (`actual` is missing when the query is too large to measure) |
| More requests from one caller than `RATE_LIMIT_MAX` per `RATE_LIMIT_WINDOW_MS`, GraphQL and REST together, with `RATE_LIMIT_MODE=enforce` | 429 | On `/graphql` a GraphQL response `{ errors: [{ message, extensions: { code: "RATE_LIMITED", retryAfter } }] }` as `application/graphql-response+json`, so Apollo Client reads it; on REST the usual body `{ statusCode, code: "RATE_LIMITED", message, retryAfter, requestId }`. Both with a `Retry-After` header in seconds, which browsers may read. In the default `log` mode nothing is refused; the API only logs a warning. |

`__typename` is free. `__schema` and `__type` count for cost like any field and have their own depth limit of 20 instead of `GRAPHQL_MAX_DEPTH`; the introspection query type generation sends is 15 deep and costs about 16,400. The cost model, the caller key and the exempt routes are in contracts/graphql-changes.md.

## Testing a declaration

```ts
import { authorizationOutcome, testPlayer } from "@badman/backend-authorization";

await expect(authorizationOutcome(FaqResolver, "createFaq", { user: testPlayer([]) })).resolves.toBe("PERMISSION_DENIED");
await expect(authorizationOutcome(ExportController, "getTeams", { http: true, user: testPlayer(["export-teams:competition"]) })).resolves.toBe("allowed");
```

`authorizationOutcome` runs the real `PolicyGuard` on the handler's marker and throws when the handler has none. `expectRequiresAny(Target, method, permissions, { refused })` checks the usual table in one call: anonymous is `UNAUTHENTICATED`, a player without permissions (or with only `refused`) is `PERMISSION_DENIED`, and each listed permission is let in.

## Tests every change must keep green

1. **Declaration test** (`apps/api/src/authorization-declarations/`, in the API so it reruns whenever any package with operations changes): every mutation, query, field resolver and REST route has a marker.
2. **Catalog test:** every permission used by a policy exists in `permissions.ts` with a matching scope type. An integration test checks `permissions.ts` against `security."Claims"`.
3. **Policy unit tests:** allowed and refused per policy.
4. **Resolver tests:** a call without the right returns `PERMISSION_DENIED` and writes nothing. The constitution's resolver test pattern is updated accordingly.
