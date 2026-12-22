/**
 * The claim catalog lives in `@badman/utils` so the database package can use
 * it too (it cannot depend on this package). Policies import it from here.
 */
export {
  ALL_PERMISSIONS,
  assertPermission,
  clubPermission,
  competitionPermission,
  globalPermission,
  isCatalogPermission,
  linkPermission,
  Permission,
} from "@badman/utils";
export type {
  ClaimType,
  ClubScopedPermission,
  CompetitionPermission,
  GlobalPermission,
  PermissionClaim,
  PermissionKey,
} from "@badman/utils";
