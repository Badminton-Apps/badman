/**
 * The claim catalog: every claim in `security."Claims"`, once (BAD-474).
 *
 * How a claim reaches a permission string (`Player.getPermissions()`):
 * - held directly, or through a role without a link: its bare name (`edit:faq`);
 * - through a role linked to a club, team or competition: prefixed with that
 *   role's `linkId` (`<linkId>_edit:role`), whatever the claim's type.
 *
 * The type says where a claim is meant to be held: `global` directly; `club`
 * and `team` through a club role (`<clubId>_edit:club`, `<clubId>_edit:team`);
 * `competition` through a competition role (`<eventId>_<name>`).
 *
 * Policies and permission helpers only accept these constants, so a check can
 * never use a permission that no claim grants. A migration that adds or removes
 * a claim updates this list; the integration test in
 * `@badman/backend-authorization` compares it with the database.
 */
export type ClaimType = "global" | "club" | "team" | "competition";

export interface PermissionClaim<T extends ClaimType = ClaimType> {
  readonly name: string;
  readonly type: T;
}

/** Claims that reach a permission with a club id in front (club and team claims). */
export type ClubScopedPermission = PermissionClaim<"club" | "team">;
export type GlobalPermission = PermissionClaim<"global">;
export type CompetitionPermission = PermissionClaim<"competition">;

function claim<T extends ClaimType>(name: string, type: T): PermissionClaim<T> {
  return Object.freeze({ name, type });
}

export const Permission = Object.freeze({
  // global
  AddClub: claim("add:club", "global"),
  AddCompetition: claim("add:competition", "global"),
  AddEvent: claim("add:event", "global"),
  AddFaq: claim("add:faq", "global"),
  AddPlayer: claim("add:player", "global"),
  ChangeAnyEncounter: claim("change-any:encounter", "global"),
  ChangeBaseTeam: claim("change-base:team", "global"),
  ChangeEnrollment: claim("change:enrollment", "global"),
  ChangeJob: claim("change:job", "global"),
  ChangeTransfer: claim("change:transfer", "global"),
  DeleteAnyTournament: claim("delete-any:tournament", "global"),
  DeleteCompetition: claim("delete:competition", "global"),
  DeletePlayer: claim("delete:player", "global"),
  DetailsAnyPlayer: claim("details-any:player", "global"),
  DetailsAnyTeam: claim("details-any:team", "global"),
  EditAnyClub: claim("edit-any:club", "global"),
  EditAnyPlayer: claim("edit-any:player", "global"),
  EditAnyTournament: claim("edit-any:tournament", "global"),
  EditClaims: claim("edit:claims", "global"),
  EditCompetition: claim("edit:competition", "global"),
  EditFaq: claim("edit:faq", "global"),
  EditRanking: claim("edit:ranking", "global"),
  EditSystemSettings: claim("edit:system-settings", "global"),
  ExportExceptionsCompetition: claim("export-exceptions:competition", "global"),
  ExportLocationsCompetition: claim("export-locations:competition", "global"),
  ExportTeamsCompetition: claim("export-teams:competition", "global"),
  RemoveClub: claim("remove:club", "global"),
  RemoveEvent: claim("remove:event", "global"),
  ResyncPoints: claim("re-sync:points", "global"),
  SyncCompetition: claim("sync:competition", "global"),
  SyncTournament: claim("sync:tournament", "global"),
  ViewAnyEnrollmentCompetition: claim("view-any:enrollment-competition", "global"),

  // club (through a club role: <clubId>_<name>)
  DetailsPlayer: claim("details:player", "club"),
  DetailsTeam: claim("details:team", "club"),
  EditClub: claim("edit:club", "club"),
  EditLocation: claim("edit:location", "club"),
  EditRole: claim("edit:role", "club"),
  ViewEnrollmentCompetition: claim("view:enrollment-competition", "club"),

  // team (also through a club role: <clubId>_<name>)
  ChangeEncounter: claim("change:encounter", "team"),
  EditTeam: claim("edit:team", "team"),
  EnterResults: claim("enter:results", "team"),

  // competition (through a competition role: <eventId>_<name>)
  ViewEnrollmentCompetitionForEvent: claim("view:enrollment-competition", "competition"),
});

export type PermissionKey = keyof typeof Permission;

/** Every claim in the catalog. */
export const ALL_PERMISSIONS: readonly PermissionClaim[] = Object.freeze(Object.values(Permission));

/** Whether `value` is one of the catalog's constants (not a look-alike object). */
export function isCatalogPermission(value: unknown): value is PermissionClaim {
  return ALL_PERMISSIONS.includes(value as PermissionClaim);
}

/** The permission string for a global claim, as `getPermissions()` returns it. */
export function globalPermission(permission: GlobalPermission): string {
  assertPermission(permission, ["global"]);
  return permission.name;
}

/** The permission string for a club or team claim held through the club's role. */
export function clubPermission(clubId: string, permission: ClubScopedPermission): string {
  assertPermission(permission, ["club", "team"]);
  return `${clubId}_${permission.name}`;
}

/** The permission string for a competition claim held through the competition's role. */
export function competitionPermission(eventId: string, permission: CompetitionPermission): string {
  assertPermission(permission, ["competition"]);
  return `${eventId}_${permission.name}`;
}

/**
 * The permission string for any claim held through the role linked to
 * `linkId` (a club, team, competition or tournament), whatever the claim's
 * type: role claims always get the role's `linkId` in front.
 */
export function linkPermission(linkId: string, permission: PermissionClaim): string {
  assertPermission(permission, ["global", "club", "team", "competition"]);
  return `${linkId}_${permission.name}`;
}

/**
 * Throws when `permission` is not a catalog constant, or its claim type is not
 * one of `types`. Types already prevent this; the check catches casts and plain
 * objects at the point a policy is built, which is module load for decorators.
 */
export function assertPermission(permission: unknown, types: readonly ClaimType[]): void {
  if (!isCatalogPermission(permission)) {
    throw new Error(`Not a permission from the claim catalog: ${JSON.stringify(permission)}`);
  }
  if (!types.includes(permission.type)) {
    throw new Error(
      `${permission.name} is a ${permission.type} claim; expected ${types.join(" or ")}`
    );
  }
}
