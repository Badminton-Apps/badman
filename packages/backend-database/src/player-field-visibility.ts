import { GlobalPermission, globalPermission, Permission } from "@badman/utils";
import { FieldMiddleware, MiddlewareContext, NextFn } from "@nestjs/graphql";

/**
 * Who may read the protected fields of a player. Declared once, as field
 * middleware on the `Player` model, so every GraphQL type built from that model
 * (team roster, club members, game players, validation outputs) follows it.
 */
export type PlayerFieldViewer = {
  id?: string;
  hasAnyPermission?: (permissions: string[]) => Promise<boolean>;
};

/** Columns whose value is hidden from most callers, so lists may not be filtered or sorted on them. */
export const PROTECTED_PLAYER_COLUMNS: readonly string[] = ["email", "phone", "birthDate", "sub"];

/** Returned instead of the login id, so clients can still tell a linked profile from an unlinked one. */
export const HIDDEN_PLAYER_SUB = "hidden";

const isLinkedPlayer = (
  viewer: PlayerFieldViewer | null | undefined
): viewer is Required<PlayerFieldViewer> =>
  !!viewer?.id && typeof viewer.hasAnyPermission === "function";

const canSee = async (
  viewer: PlayerFieldViewer | null | undefined,
  playerId: string | null | undefined,
  permission: GlobalPermission
): Promise<boolean> => {
  if (!playerId || !isLinkedPlayer(viewer)) return false;
  if (viewer.id === playerId) return true;
  return viewer.hasAnyPermission([globalPermission(permission)]);
};

/**
 * Contact details and birth date: the player, or a holder of the global details claim.
 * The club claim `details:player` reaches a permission as `<clubId>_details:player`
 * and is not checked here: no rule yet says which club's admins see which player.
 */
export const canSeePlayerDetails = (
  viewer: PlayerFieldViewer | null | undefined,
  playerId: string | null | undefined
) => canSee(viewer, playerId, Permission.DetailsAnyPlayer);

/** Rights, roles and personal settings: the player, or whoever manages rights. */
export const canSeePlayerAccount = (
  viewer: PlayerFieldViewer | null | undefined,
  playerId: string | null | undefined
) => canSee(viewer, playerId, Permission.EditClaims);

/** The login id: the player, or whoever may edit the player. */
export const canSeePlayerSub = (
  viewer: PlayerFieldViewer | null | undefined,
  playerId: string | null | undefined
) => canSee(viewer, playerId, Permission.EditAnyPlayer);

const viewerOf = (ctx: MiddlewareContext): PlayerFieldViewer | undefined => ctx.context?.req?.user;

const playerIdOf = (ctx: MiddlewareContext): string | undefined => ctx.source?.id;

export const playerDetailsField: FieldMiddleware = async (ctx: MiddlewareContext, next: NextFn) =>
  (await canSeePlayerDetails(viewerOf(ctx), playerIdOf(ctx))) ? next() : null;

export const playerAccountField: FieldMiddleware = async (ctx: MiddlewareContext, next: NextFn) =>
  (await canSeePlayerAccount(viewerOf(ctx), playerIdOf(ctx))) ? next() : null;

export const playerSubField: FieldMiddleware = async (ctx: MiddlewareContext, next: NextFn) => {
  if (await canSeePlayerSub(viewerOf(ctx), playerIdOf(ctx))) return next();
  return (await next()) ? HIDDEN_PLAYER_SUB : null;
};
