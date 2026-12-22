/**
 * Stable, machine-readable error codes that resolvers attach to thrown
 * `GraphQLError.extensions.code`. Clients pin behavior to these strings; the
 * human-readable `message` is a fallback only.
 *
 * Adding a code: append a key here, document the per-code `extensions` payload
 * in the resolver's contract document under `specs/`, and add a row to
 * `docs/tech-debt.md` only if shipping the code requires a knowing compromise.
 *
 * Removing a code is a breaking contract change for every consumer of the
 * affected resolver — coordinate with the active frontend repo first.
 */
export const ErrorCode = {
  // Cross-cutting
  UNAUTHENTICATED: "UNAUTHENTICATED",
  BAD_USER_INPUT: "BAD_USER_INPUT",
  PERMISSION_DENIED: "PERMISSION_DENIED",
  NOT_FOUND: "NOT_FOUND",
  INTERNAL_ERROR: "INTERNAL_ERROR",

  // Enrollment (packages/backend-graphql/src/resolvers/event/competition/enrollment.resolver.ts)
  TEAM_NOT_FOUND: "TEAM_NOT_FOUND",
  SUB_EVENT_NOT_FOUND: "SUB_EVENT_NOT_FOUND",
  SEASON_MISMATCH: "SEASON_MISMATCH",

  // Team (packages/backend-graphql/src/resolvers/team/team.resolver.ts)
  CLUB_NOT_FOUND: "CLUB_NOT_FOUND",
  PLAYER_NOT_FOUND: "PLAYER_NOT_FOUND",
  RANKING_NOT_FOUND: "RANKING_NOT_FOUND",

  // Club membership (packages/backend-graphql/src/resolvers/club/club.resolver.ts)
  MEMBERSHIP_NOT_FOUND: "MEMBERSHIP_NOT_FOUND",

  // Index calculation (packages/backend-graphql/src/resolvers/event/competition/calculate-index/calculate-index.resolver.ts)
  RANKING_SYSTEM_NOT_FOUND: "RANKING_SYSTEM_NOT_FOUND",

  // Event entry finalisation (packages/backend-graphql/src/resolvers/event/entry.resolver.ts)
  NO_TEAMS_TO_FINALISE: "NO_TEAMS_TO_FINALISE",

  // Enrollment period: every way of creating teams or enrollments (packages/backend-graphql/src/resolvers/event/competition/enrollment-window.ts, docs/enrollment-rules.md)
  ENROLLMENT_CLOSED: "ENROLLMENT_CLOSED",

  // Atomic enrollment submission (packages/backend-graphql/src/resolvers/event/competition/submit-enrollment.resolver.ts),
  // and an impossible game score with `issue: "game-score"` (packages/backend-graphql/src/resolvers/game/game-score.ts, docs/result-entry-rules.md)
  // and a line-up a blocking rule refuses with `issue: "line-up-rules"` (packages/backend-graphql/src/resolvers/event/competition/assembly.resolver.ts, docs/line-up-rules.md)
  VALIDATION_FAILED: "VALIDATION_FAILED",

  // Queue introspection (packages/backend-graphql/src/resolvers/queue/queue.resolver.ts)
  QUEUE_JOB_NOT_FOUND: "QUEUE_JOB_NOT_FOUND",

  // Result entry (packages/backend-graphql/src/resolvers/event/competition/result-edit-window.ts)
  RESULT_EDIT_WINDOW_CLOSED: "RESULT_EDIT_WINDOW_CLOSED",
  ENCOUNTER_NOT_STARTED: "ENCOUNTER_NOT_STARTED",
  ENCOUNTER_FINISHED: "ENCOUNTER_FINISHED",
  // From the planned start only the game leader changes the line-up and the temporary captains
  // (C320 art. 75§3, BAD-494); extensions { encounterId, startsAt }. See docs/result-entry-rules.md.
  ENCOUNTER_STARTED: "ENCOUNTER_STARTED",

  // Encounter date change (packages/backend-graphql/src/resolvers/event/competition/encounter-change.resolver.ts)
  ENCOUNTER_NOT_FOUND: "ENCOUNTER_NOT_FOUND",
  ENCOUNTER_CHANGE_NOT_FOUND: "ENCOUNTER_CHANGE_NOT_FOUND",
  ENCOUNTER_CHANGE_DATE_NOT_FOUND: "ENCOUNTER_CHANGE_DATE_NOT_FOUND",
  DEADLINE_PASSED: "DEADLINE_PASSED",
  DATE_OUT_OF_SEASON: "DATE_OUT_OF_SEASON",
  DUPLICATE_DATE: "DUPLICATE_DATE",
  INVALID_STATE: "INVALID_STATE",
  DATE_NOT_ENDORSED: "DATE_NOT_ENDORSED",

  // A delete the database refuses because other records still refer to the row: a club with
  // teams, or a team with encounters (BAD-472); extensions { entity, id }, for deleteTeams
  // { entity, clubId, season, teamIds }. Not returned since soft delete (BAD-475): no mutation
  // removes these rows any more. Kept because clients pinned it.
  HAS_HISTORY: "HAS_HISTORY",

  // Request limits (BAD-487). A query nested too deep or asking for too much data, refused
  // before any resolver runs; extensions { limit: "depth" | "cost", max, actual? }.
  // (packages/backend-graphql/src/query-limits/query-limits.ts)
  QUERY_TOO_COMPLEX: "QUERY_TOO_COMPLEX",
  // Too many requests from one caller (HTTP 429 with a Retry-After header); extensions
  // { retryAfter } in seconds. (apps/api/src/rate-limit.ts)
  RATE_LIMITED: "RATE_LIMITED",
  // restore*: an active record has taken a unique key of the deleted one since it was deleted
  // (BAD-475): its slug, its club number or member id (on their own, or together with the name),
  // or its login; extensions { entity, id }.
  RESTORE_CONFLICT: "RESTORE_CONFLICT",
  // createClub / createPlayer: a deleted record has the same federation key (club number,
  // member id); restore it instead (BAD-475). extensions { entity, id, field }.
  DELETED_RECORD_EXISTS: "DELETED_RECORD_EXISTS",
  // removeClub: the club still has active (not deleted) teams, of any season; delete those
  // first (BAD-475). extensions { activeTeamCount }.
  CLUB_HAS_ACTIVE_TEAMS: "CLUB_HAS_ACTIVE_TEAMS",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
