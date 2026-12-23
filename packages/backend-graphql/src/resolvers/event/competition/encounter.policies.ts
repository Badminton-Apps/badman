import { loadOnce, Policy, PolicyContext } from "@badman/backend-authorization";
import { EncounterCompetition } from "@badman/backend-database";
import { IsUUID } from "@badman/utils";

type EncounterArgs = { encounterId?: string };

/** The clubs of the home and away team of `args.encounterId`, loaded once per request. */
async function clubsOfEncounter(args: EncounterArgs, context: PolicyContext<unknown>) {
  const id = args.encounterId;
  if (!id || !IsUUID(id)) return null;
  return loadOnce(context, `EncounterClubs:${id}`, async () => {
    const found = await EncounterCompetition.findByPk(id, {
      attributes: ["id", "gameLeaderId"],
      include: [
        { association: "home", attributes: ["id", "clubId"] },
        { association: "away", attributes: ["id", "clubId"] },
      ],
    });
    return found
      ? { home: found.home?.clubId, away: found.away?.clubId, gameLeaderId: found.gameLeaderId }
      : null;
  });
}

/** The home team's club of the encounter, for `clubClaim` (BAD-464). */
export async function homeClubOfEncounter(args: EncounterArgs, context: PolicyContext<unknown>) {
  return (await clubsOfEncounter(args, context))?.home;
}

/** The away team's club of the encounter, for `clubClaim` (BAD-464). */
export async function awayClubOfEncounter(args: EncounterArgs, context: PolicyContext<unknown>) {
  return (await clubsOfEncounter(args, context))?.away;
}

/** The caller is the game leader of `args.encounterId`. */
export const gameLeaderOfEncounter: Policy<EncounterArgs> = {
  name: "gameLeaderOfEncounter",
  async can(context) {
    if (!context.user?.id) return false;
    const encounter = await clubsOfEncounter(context.args, context as PolicyContext<unknown>);
    return !!encounter?.gameLeaderId && encounter.gameLeaderId === context.user.id;
  },
};
