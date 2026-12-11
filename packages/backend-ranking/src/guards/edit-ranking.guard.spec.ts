import { Player } from "@badman/backend-database";
import { ExecutionContext, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { EditRankingGuard } from "./edit-ranking.guard";

/** The ranking upload is only for ranking administrators (BAD-433). */
describe("EditRankingGuard (BAD-433)", () => {
  const guard = new EditRankingGuard();

  const contextFor = (user: unknown) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;

  const buildUser = (allowed: boolean) =>
    ({
      id: "user-uuid",
      hasAnyPermission: jest.fn().mockResolvedValue(allowed),
    }) as unknown as Player;

  it("rejects a request without a user (401)", async () => {
    await expect(guard.canActivate(contextFor(undefined))).rejects.toThrow(UnauthorizedException);
  });

  it("rejects a token payload that did not resolve to a player (401)", async () => {
    await expect(guard.canActivate(contextFor({ sub: "auth0|unknown" }))).rejects.toThrow(
      UnauthorizedException
    );
  });

  it("rejects a user without edit:ranking (403)", async () => {
    const user = buildUser(false);
    await expect(guard.canActivate(contextFor(user))).rejects.toThrow(ForbiddenException);
    expect(user.hasAnyPermission).toHaveBeenCalledWith(["edit:ranking"]);
  });

  it("allows a user with edit:ranking", async () => {
    await expect(guard.canActivate(contextFor(buildUser(true)))).resolves.toBe(true);
  });
});
