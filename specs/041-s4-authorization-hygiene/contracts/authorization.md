# Contract: Declaring and Enforcing Authorization

**Audience**: backend developers adding or changing a mutation, query or REST route.
**Spec**: FR-001 to FR-008, FR-016 to FR-020 | **Research**: R1 to R4, R9

## Markers

Every GraphQL mutation and every REST write (`@Post`, `@Put`, `@Patch`, `@Delete`) carries exactly one of these. So does every REST `@Get` outside the public controllers.

| Marker | Meaning |
| --- | --- |
| `@Public()` | Anyone, including anonymous callers. Use only for data that is public under C320 (calendar, standings, results) or for technical routes (health, version). |
| `@LoggedIn()` | Any caller linked to a player. Use only when the operation touches the caller's own rows (own notifications, own push subscription). |
| `@Authorize(...policies)` | Passes when at least one policy passes. |

A query without a marker stays public, as today. A query that returns non-public data gets `@Authorize` or `@LoggedIn`. A public query can still hide data: protected player fields (FR-009) and line-ups of encounters not yet played (FR-040) are filtered when read, not by markers.

## Policies

```ts
@Authorize(
  global(Permission.EditAnyClub),
  club(Permission.EditClub, (args) => args.data.clubId),
)
@Mutation(() => Club)
async updateClub(@User() user: Player, @Args("data") data: ClubUpdateInput) { … }
```

| Helper | Grants when the user holds |
| --- | --- |
| `global(p)` | `p` |
| `club(p, scopeOf)` | `p`, or `<clubId>_p` for the club `scopeOf` returns |
| `team(p, scopeOf)` | `<clubId>_p` for the team's club (team claims sit in club roles) |
| `competition(p, scopeOf)` | `p`, `<eventId>_p` or `<provinceId>_p` for the competition the entity belongs to; a competition without a province only accepts `p` |
| `province(p, scopeOf)` | `p` or `<provinceId>_p` |
| `self(scopeOf)` | the caller is the player `scopeOf` returns |
| named policies | rules beyond a claim, e.g. `encounterTeamCaptain`, `gameLeaderInWindow`, `clubAdminOfPlayer` |

- **Scope loaders:** `scopeOf(args, ctx)` may return an id or a promise. Loaders that read an entity put it in the request cache (`ctx.loaded`), so the resolver can reuse it.
- **Constants only:** `Permission` constants come from `@badman/backend-authorization/permissions`. String literals are not accepted by the helpers, and the type system enforces this.
- **Location:** named policies live next to the domain they protect, for example `packages/backend-graphql/src/resolvers/event/competition/policies/`. They must be pure functions of user, args and loaded entities, with unit tests.

## Outcomes

| Caller | Policy result | Response |
| --- | --- | --- |
| No token, or an invalid one | — | `UNAUTHENTICATED` (GraphQL) / 401 (REST) |
| Valid token, not linked to a player, operation not `@Public` | — | `UNAUTHENTICATED`, except `claimAccount` |
| Linked player | none passes | `PERMISSION_DENIED` / 403 |
| Linked player | one passes | resolver runs |
| Anonymous on `@Authorize` | — | `UNAUTHENTICATED`, in every environment |

## Error formatting

All GraphQL errors pass through one `formatError`:

| Thrown | Client receives |
| --- | --- |
| `GraphQLError` with a registry code | Unchanged |
| `UnauthorizedException` | `UNAUTHENTICATED` |
| `ForbiddenException` | `PERMISSION_DENIED` |
| `NotFoundException` | `NOT_FOUND` (new registry code) |
| `BadRequestException` | `BAD_USER_INPUT` |
| Anything else | `INTERNAL_ERROR`, message "Something went wrong", `extensions.requestId` set. The original is logged and sent to Sentry. |

REST uses an exception filter with the same mapping (401/403/404/400/500, body `{ code, message, requestId }`).

## Tests every change must keep green

1. **Declaration test:** every mutation and REST route has a marker.
2. **Catalog test:** every permission used by a policy exists in `permissions.ts` with a matching scope type. An integration test checks `permissions.ts` against `security."Claims"`.
3. **Policy unit tests:** allowed and refused per policy.
4. **Resolver tests:** a call without the right returns `PERMISSION_DENIED` and writes nothing. The constitution's resolver test pattern is updated accordingly.
