import { Player } from "@badman/backend-database";
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";

/**
 * Requires a logged-in user with `edit:ranking` (BAD-433). The global
 * PermGuard lets requests without a token through and sets `request.user`
 * only for a valid one, so this guard does the check.
 */
@Injectable()
export class EditRankingGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const user: Player | undefined = ctx.switchToHttp().getRequest().user;
    if (!user?.id) {
      throw new UnauthorizedException("Login required");
    }
    if (!(await user.hasAnyPermission(["edit:ranking"]))) {
      throw new ForbiddenException("Insufficient permissions");
    }
    return true;
  }
}
