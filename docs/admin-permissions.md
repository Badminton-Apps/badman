# Admin Permissions Playbook

How to manually grant or revoke permissions for a user directly in the database. Useful for local development, testing, and production incidents.

## Schema overview

```
"Players"                              — player records (identified by email)
security."Claims"                      — available permission claims
security."PlayerClaimMemberships"      — junction: which player has which claim
security."Roles"                       — entity-scoped or global role containers
security."PlayerRoleMemberships"       — junction: which player has which role
security."RoleClaimMemberships"        — junction: which role has which claim
```

Claims have a `type` of `global`, `club`, `team`, `competition`, or `tournament`.

---

## Step 1 — Find the player

```sql
SELECT id, email, "firstName", "lastName"
FROM "Players"
WHERE email = 'user@example.com';
```

---

## Step 2 — See what claims exist

### All global claims (system-wide admin permissions)

```sql
SELECT id, name, description
FROM security."Claims"
WHERE LOWER(type) = 'global'
ORDER BY name;
```

### All claims by type

```sql
SELECT id, name, type, description
FROM security."Claims"
ORDER BY type, name;
```

The claim catalog, as of 2026-12-22. Code uses the `Permission` constants from [`permissions.ts`](../packages/utils/src/lib/permissions.ts) (re-exported from `@badman/backend-authorization`), never a string; a migration that adds or removes a claim updates that file, and `permissions.integration.spec.ts` compares it with the database. Club and team claims reach a player through a club role as `<clubId>_<name>`, competition claims through a competition role as `<eventId>_<name>`.

| Name | Type | Constant | Purpose |
| --- | --- | --- | --- |
| `add:club` | global | `Permission.AddClub` | Add a new club |
| `add:competition` | global | `Permission.AddCompetition` | Create or copy a competition |
| `add:event` | global | `Permission.AddEvent` | Add sub-events to a ranking group |
| `add:faq` | global | `Permission.AddFaq` | Add FAQ entries |
| `add:player` | global | `Permission.AddPlayer` | Create a player by hand (`createPlayer`) |
| `change-any:encounter` | global | `Permission.ChangeAnyEncounter` | Change any encounter (dates, results, captains); edit the moving-encounters setting |
| `change-base:team` | global | `Permission.ChangeBaseTeam` | Change a team's base players |
| `change:enrollment` | global | `Permission.ChangeEnrollment` | Open/close enrollment settings; enroll after the deadline (BAD-399) |
| `change:job` | global | `Permission.ChangeJob` | Run/edit cron jobs, inspect queues, queue jobs |
| `change:transfer` | global | `Permission.ChangeTransfer` | Accept/reject player transfers; confirm memberships |
| `delete-any:tournament` | global | `Permission.DeleteAnyTournament` | Delete a tournament |
| `delete:competition` | global | `Permission.DeleteCompetition` | Delete a competition |
| `delete:player` | global | `Permission.DeletePlayer` | Delete a player |
| `details-any:player` | global | `Permission.DetailsAnyPlayer` | See every player's contact details and birth date |
| `details-any:team` | global | `Permission.DetailsAnyTeam` | See every team's phone and email |
| `edit-any:club` | global | `Permission.EditAnyClub` | Edit any club, its teams, locations, memberships and roles |
| `edit-any:player` | global | `Permission.EditAnyPlayer` | Edit any player; see login ids; decide profile claims |
| `edit-any:tournament` | global | `Permission.EditAnyTournament` | Edit any tournament |
| `edit:claims` | global | `Permission.EditClaims` | Assign claims to players and roles (full admin in practice) |
| `edit:competition` | global | `Permission.EditCompetition` | Edit competitions; enroll after the deadline (BAD-399) |
| `edit:faq` | global | `Permission.EditFaq` | Edit FAQ content |
| `edit:ranking` | global | `Permission.EditRanking` | Edit ranking systems and players' rankings |
| `edit:system-settings` | global | `Permission.EditSystemSettings` | Edit system settings |
| `export-exceptions:competition` | global | `Permission.ExportExceptionsCompetition` | Export competition exceptions |
| `export-locations:competition` | global | `Permission.ExportLocationsCompetition` | Export competition locations |
| `export-teams:competition` | global | `Permission.ExportTeamsCompetition` | Export competition teams |
| `remove:club` | global | `Permission.RemoveClub` | Delete a club |
| `remove:event` | global | `Permission.RemoveEvent` | Remove sub-events from a ranking group |
| `re-sync:points` | global | `Permission.ResyncPoints` | Re-sync ranking points |
| `sync:competition` | global | `Permission.SyncCompetition` | Sync competition data |
| `sync:tournament` | global | `Permission.SyncTournament` | Sync tournament data |
| `view-any:enrollment-competition` | global | `Permission.ViewAnyEnrollmentCompetition` | View any club's enrollment (frontend only, see BAD-396) |
| `details:player` | club | `Permission.DetailsPlayer` | Club claim, not checked yet (no rule says which club sees which player) |
| `details:team` | club | `Permission.DetailsTeam` | See the club's teams' phone and email |
| `edit:club` | club | `Permission.EditClub` | Edit the club, its teams and memberships; decide profile claims of its members |
| `edit:location` | club | `Permission.EditLocation` | Edit the club's locations and their availability |
| `edit:role` | club | `Permission.EditRole` | Manage the club's roles |
| `view:enrollment-competition` | club | `Permission.ViewEnrollmentCompetition` | View own club's enrollment (frontend only, see BAD-396) |
| `change:encounter` | team | `Permission.ChangeEncounter` | Move the club's encounters (encounter changes) |
| `edit:team` | team | `Permission.EditTeam` | Edit the club's teams' players and line-ups |
| `enter:results` | team | `Permission.EnterResults` | Enter results of the club's encounters |
| `view:enrollment-competition` | competition | `Permission.ViewEnrollmentCompetitionForEvent` | View a competition's enrollments (competition role) |

After the enrollment deadline only Badminton Vlaanderen can still create teams and enrollments: `change:enrollment`, `edit:competition` or `edit-any:club`. See [enrollment-rules.md](enrollment-rules.md).

> Always run the query above to get the current list — new claims are added via migrations and may not appear here.

### Game leader (no claim)

The game leader of an encounter (`EncounterCompetition.gameLeaderId`) is a per-encounter role, not a claim. Besides entering the result, the game leader may save both teams' assemblies (`createAssembly`) and set the temporary captains (`updateTempTeamCaptain`) of that encounter, but only from the planned start until the encounter is marked finished, and never later than 36 hours after the start. Before the start the call fails with `ENCOUNTER_NOT_STARTED`, once the encounter is finished with `ENCOUNTER_FINISHED`, after the 36 hours with `RESULT_EDIT_WINDOW_CLOSED`. Once the encounter is finished the game leader also cannot change the players of a game or reopen the encounter (`ENCOUNTER_FINISHED`); player corrections then go through an encounter admin. Captains, temporary captains and claim holders (`change-any:encounter`, `edit-any:club`, `{clubId}_edit:team`, `{clubId}_enter:results`) are not subject to this period. See [result-entry-rules.md](result-entry-rules.md).

---

## Step 3 — See what a user currently has

### By player UUID

```sql
SELECT c.name, c.type, c.description
FROM security."PlayerClaimMemberships" pcm
JOIN security."Claims" c ON c.id = pcm."claimId"
WHERE pcm."playerId" = '<player-uuid>'
ORDER BY c.type, c.name;
```

### By email (convenience)

```sql
SELECT c.name, c.type, c.description
FROM security."PlayerClaimMemberships" pcm
JOIN "Players" p ON p.id = pcm."playerId"
JOIN security."Claims" c ON c.id = pcm."claimId"
WHERE p.email = 'user@example.com'
ORDER BY c.type, c.name;
```

---

## Step 4 — Grant a permission

### Grant a specific claim (by player UUID)

```sql
INSERT INTO security."PlayerClaimMemberships" ("playerId", "claimId", "createdAt", "updatedAt")
SELECT '<player-uuid>', id, NOW(), NOW()
FROM security."Claims"
WHERE name = 'change:enrollment'
ON CONFLICT DO NOTHING;
```

### Grant a specific claim (by email)

```sql
INSERT INTO security."PlayerClaimMemberships" ("playerId", "claimId", "createdAt", "updatedAt")
SELECT p.id, c.id, NOW(), NOW()
FROM "Players" p
CROSS JOIN security."Claims" c
WHERE p.email = 'user@example.com'
  AND c.name = 'change:enrollment'
ON CONFLICT DO NOTHING;
```

### Grant all global claims (full admin, by player UUID)

```sql
INSERT INTO security."PlayerClaimMemberships" ("playerId", "claimId", "createdAt", "updatedAt")
SELECT '<player-uuid>', id, NOW(), NOW()
FROM security."Claims"
WHERE LOWER(type) = 'global'
ON CONFLICT DO NOTHING;
```

### Grant all global claims (full admin, by email)

```sql
INSERT INTO security."PlayerClaimMemberships" ("playerId", "claimId", "createdAt", "updatedAt")
SELECT p.id, c.id, NOW(), NOW()
FROM "Players" p
CROSS JOIN security."Claims" c
WHERE p.email = 'user@example.com'
  AND LOWER(c.type) = 'global'
ON CONFLICT DO NOTHING;
```

> `ON CONFLICT DO NOTHING` makes all grant queries safe to run multiple times.

---

## Step 5 — Revoke a permission

### Revoke a specific claim (by player UUID)

```sql
DELETE FROM security."PlayerClaimMemberships"
WHERE "playerId" = '<player-uuid>'
  AND "claimId" = (SELECT id FROM security."Claims" WHERE name = 'change:enrollment');
```

### Revoke a specific claim (by email)

```sql
DELETE FROM security."PlayerClaimMemberships"
WHERE "playerId" = (SELECT id FROM "Players" WHERE email = 'user@example.com')
  AND "claimId" = (SELECT id FROM security."Claims" WHERE name = 'change:enrollment');
```

### Revoke all global claims from a user (by email)

```sql
DELETE FROM security."PlayerClaimMemberships"
WHERE "playerId" = (SELECT id FROM "Players" WHERE email = 'user@example.com')
  AND "claimId" IN (SELECT id FROM security."Claims" WHERE LOWER(type) = 'global');
```

### Revoke all claims from a user

```sql
DELETE FROM security."PlayerClaimMemberships"
WHERE "playerId" = '<player-uuid>';
```

---

## Full example: make a user a global admin

```sql
-- 1. Find the player
SELECT id, email FROM "Players" WHERE email = 'user@example.com';

-- 2. Grant all global claims (replace the UUID)
INSERT INTO security."PlayerClaimMemberships" ("playerId", "claimId", "createdAt", "updatedAt")
SELECT '<player-uuid>', id, NOW(), NOW()
FROM security."Claims"
WHERE LOWER(type) = 'global'
ON CONFLICT DO NOTHING;

-- 3. Verify
SELECT c.name FROM security."PlayerClaimMemberships" pcm
JOIN security."Claims" c ON c.id = pcm."claimId"
WHERE pcm."playerId" = '<player-uuid>'
ORDER BY c.name;
```

---

## Automation

To grant all global claims to the configured admin user in a fresh environment:

```bash
npm run seed:admin
```

---

## Notes

- Permissions take effect immediately — no restart needed.
- `PlayerClaimMemberships` has no `clubId` column. Club-scoped claims (`type = 'club'`) are granted globally to the player — the app resolves club context from club membership via `Role.linkId`.
- The in-process permission cache (`_cachedPermissions` on the Player model) is not invalidated when claims change in the DB. Changes apply on next request that loads a fresh Player instance.

---

## Architecture Audit

### How it works end-to-end

1. `PermGuard` (global `APP_GUARD`) validates the Bearer JWT via Auth0 JWKS, with the signing key named by the token's `kid`, puts the payload on `request.authPayload` and loads the `Player` row into `request.user`. A login without a player leaves `request.user` empty. Does **not** block requests without a token — access control is left to the operation's marker (`PolicyGuard`) or the resolver.
2. The `@User()` decorator returns `request.user`, or an `AnonymousUser` that fails every permission check in every environment (BAD-471).
3. Resolver calls `await user.hasAnyPermission([...])` — a simple `Array.includes` over a flat string array.
4. That array is built by `getPermissions()` on the Player model:
   - Direct claims → their `.name` verbatim (e.g. `"edit:claims"`)
   - Role claims → prefixed with the role's `linkId` (e.g. `"<club-uuid>_edit:club"`)
   - Cached in `_cachedPermissions` for the lifetime of the Player instance.

Permission string conventions:

| Pattern                | Example              | Meaning                              |
| ---------------------- | -------------------- | ------------------------------------ |
| `verb:resource`        | `edit:claims`        | Global                               |
| `<uuid>_verb:resource` | `<clubId>_edit:club` | Scoped to specific entity            |
| `verb-any:resource`    | `edit-any:club`      | Override for any entity of that type |

### Issues

#### 🔴 Critical

**No permission name constants.**
Claim strings are hardcoded across ~30 resolver files (`"edit:claims"`, `"edit:ranking"`, `"change:enrollment"`, …). A typo silently grants no access with no error. A single `permissions.ts` constants file would catch this at compile time.

**`canExecute` utility exists but is never used.**
`libs/backend/graphql/src/utils/can-exexcute.ts` defines a structured permission-check helper. Zero imports. Every resolver re-implements the same inline `if (!(await user.hasAnyPermission([...]))) throw new UnauthorizedException(...)` pattern. Either adopt it everywhere or delete it.

**~~Dev mode grants all permissions automatically.~~** Fixed in BAD-471: the anonymous user fails every check in every environment.

#### 🟡 Moderate

**Permission cache never invalidated.**
`_cachedPermissions` is a Promise stored on the Player instance with no TTL and no event-based flush. If a role or claim is changed in the DB mid-session, the player retains stale permissions until a fresh Player is loaded. Fix: clear `_cachedPermissions` in the claim/role mutation resolvers after commit, or add a short TTL.

**~~`Role.locked` is not enforced.~~** Fixed in BAD-471: a locked role (a predefined system role) is only changed or deleted by `edit:claims` holders; club admins may add and remove members, but not the last one.

**Inconsistent fallback patterns.**
Some resolvers check `[scoped, edit-any:X]` (correct), others check only the scoped form (incomplete). `claim.resolver.ts` has no `edit-any` fallback at all. No documented rule for when a global override should exist.

**Frontend wildcard matching, backend has none.**
`libs/frontend/modules/auth/src/services/claims.service.ts:73` supports `"edit:*"` via partial string match. `hasAnyPermission` on the backend is exact-string only. The two systems diverge silently — a frontend check that passes may not correspond to any real backend permission.

**`null_edit:club` string can be assembled.**
`player.model.ts:348`: `` `${r.linkId}_${c.name}` `` — if `linkId` is null (a global role with a claim), this produces the string `"null_edit:club"`. It gets filtered out before being returned, but the construction is wrong. Global roles should be detected by `linkType === 'global'` and their claims added unprefixed.

**No audit log.**
Claim grants and role assignments have no history beyond `createdAt`/`updatedAt` on join tables. There is no way to answer "who granted this permission, and when?"

#### 🟢 Minor

**`Claim.category` is unused.** It is part of the unique constraint `(name, category, type)` but is never queried or used for grouping. Dead schema weight.

**Backwards-compat seeder code should be a migration.**
`database/seeders/utils/permissions.ts` — `ensureRole()` checks at runtime whether the old `clubId` column exists. This belongs in a one-time migration, not in code that runs on every seed.

**Mixed null-check patterns before permission calls.**
Some resolvers: `if (!user || !(await user.hasAnyPermission(...)))`. Others assume `user` is always defined. No consistent guard contract.

---

### Recommendations

Priority order — each item is independent and can be done in isolation.

#### 1. Centralize claim name constants

Done in BAD-474: the `Permission` catalog in [`permissions.ts`](../packages/utils/src/lib/permissions.ts). Policies (`globalClaim`, `clubClaim`, `teamClaim`) and `holds()` only take its constants.

#### 2. Wire up or delete `canExecute`

Done in BAD-474: deleted. Every mutation and REST route declares its permission with a marker (`@Authorize`, `@LoggedIn`, `@Public`); decisions inside a resolver use `holds()`.

#### 3. Fix `null_edit:club` — skip global roles in prefix (Low effort)

```typescript
// player.model.ts getPermissions()
const scopedClaims = roles.flatMap(
  (role) =>
    role.linkType === "global"
      ? role.Claims.map((c) => c.name) // global role: no prefix
      : role.Claims.map((c) => `${role.linkId}_${c.name}`) // scoped role: prefix
);
```

#### 4. Remove dev auto-grant

Done in BAD-471 (`AnonymousUser`).

#### 5. Enforce `Role.locked`

Done in BAD-471 (`role.resolver.ts`, `assertLockedRoleEditable`).

#### 6. Document and enforce the `edit-any` fallback rule (Medium effort)

Decide the rule (e.g. _every entity-scoped check must also accept the corresponding `verb-any:resource` global_), document it in this file, and audit all resolvers for compliance. Likely a one-day pass across the resolver directory.

#### 7. Add permission cache invalidation (Medium effort)

After a successful claim or role mutation commit, clear `_cachedPermissions` on any in-scope Player instances — or simply nullify it per-request (cache within one request only, not across requests). The per-request approach is safest and requires only moving the cache from the model instance to the GraphQL context.

#### 8. Add basic audit logging (Medium effort)

In `claim.resolver.ts` and `role.resolver.ts`, after each write, emit a structured log line:

```
[permission-change] actor=<actorId> action=grant|revoke target=<playerId> claim=<name>
```

No schema changes needed — logging only. A database audit table is a larger follow-up.

#### 9. Resolve frontend/backend wildcard mismatch (Medium effort)

Pick one:

- Add wildcard matching to `hasAnyPermission` on the backend (`edit:*` matches any `edit:X`), or
- Remove wildcard usage from the frontend and use explicit permission names everywhere.

The backend-side fix is ~10 lines; the frontend audit is the bigger task.
