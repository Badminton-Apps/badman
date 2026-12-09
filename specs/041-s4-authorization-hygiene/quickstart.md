# Quickstart: Verifying S4 Locally

**Spec**: [spec.md](spec.md) | **Plan**: [plan.md](plan.md)

Run against the local dev database (`npm run docker:up`, migrations applied, `npm run seed:test-data`). Never point the API or workers at the production copy. Workers push scores to Visual.

## Every change

```bash
pnpm turbo run lint test --filter=@badman/backend-authorization --filter=@badman/backend-graphql
```

- The declaration test lists any mutation or REST route without a marker.
- The catalog test lists any permission that doesn't exist or has the wrong scope type.

## US1 / US2: policies and scope

1. Start the API (`pnpm turbo run dev --filter=api`). It uses `QUEUE_DB=15` and `REDIS_DATABASE=15`.
2. Run three calls per changed mutation:
   - without a token: expect `UNAUTHENTICATED`;
   - as a seeded player without rights: expect `PERMISSION_DENIED`;
   - as a seeded club admin: expect success.
3. As a club admin of club A, send an update for a club A record with club B's id in a scope field. Expect a schema error or `BAD_USER_INPUT`, and no change in the database.

## US3: personal data

```graphql
query { team(id: "<seeded team>") { players { id fullName email phone birthDate } } }
```

- **Without a token:** expect `email`, `phone` and `birthDate` to be `null`.
- **As that team's club admin:** expect values.
- **`sub`:** querying it is a schema error.

## US4: errors

- **Unexpected error:** make a resolver throw a plain `Error` in a test. Expect `INTERNAL_ERROR` with a `requestId`. The log line has the same id.
- **Dev bypass gone:** with `NODE_ENV=development`, an anonymous call to a protected mutation returns `UNAUTHENTICATED`.

## US5: soft delete

On the dev database:

1. Remove a seeded club through the API.
2. Expect it to be missing from `clubs` and search, while its teams' encounters and games still exist.
3. As a global admin, run `deletedRecords(entity: CLUB)`, then `restoreClub(id)`. Expect the club to be back.
4. Check `system."Logs"`: expect `RecordDeleted` and `RecordRestored` entries.

For the cascade migration, run `up` and `down` on the dev database. Before the PR, run the read-only orphan check on the production copy (aggregate counts only).

## US6: provinces

1. Create a role with `linkType: province` for `BE-VAN`, with the provincial claims, and add a seeded player to it.
2. As that player:
   - change an encounter in an Antwerp competition: expect success;
   - in a Limburg competition: expect `PERMISSION_DENIED`;
   - in a competition without a province: expect `PERMISSION_DENIED`.

## US7: queues

With the sync worker on Redis database 15, add a job that throws to each queue (test helper). Expect:
- 3 attempts with backoff;
- one Sentry event (or log line when Sentry is off locally);
- the job listed under failed jobs in the admin queue view.

A job marked `attempts: 1` fails once.

## US8: audit and request id

- **Audit:** change a role's claims. Expect a `RoleChanged` entry with the old and new claims.
- **Request id:** send a request with header `x-request-id: test-123`. Expect every log line of that request to carry `test-123`.
