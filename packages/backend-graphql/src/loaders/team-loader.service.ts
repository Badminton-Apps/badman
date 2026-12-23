import { Team } from "@badman/backend-database";
import { Injectable, Logger, Scope } from "@nestjs/common";
import DataLoader from "dataloader";
import { Op } from "sequelize";
import { reindexByKey } from "./dataloader-helpers";

/**
 * Request-scoped DataLoader for batching Team lookups by ID.
 *
 * Collects all team IDs arriving in one microtask tick (home + away from
 * multiple EncounterCompetition rows), issues a single
 * `Team.findAll({ where: { id: { [Op.in]: [...ids] } } })`, and resolves
 * every caller from the shared result.  Missing IDs resolve to `null`.
 * The instance is discarded at request end so no cross-request cache
 * leakage occurs.
 *
 * Reused by: EncounterCompetitionResolver (home + away field resolvers).
 */
@Injectable({ scope: Scope.REQUEST })
export class TeamLoaderService {
  private readonly logger = new Logger(TeamLoaderService.name);
  private readonly loader = new DataLoader<string, Team | null>((ids) => this.batchTeamsByIds(ids));

  /**
   * Load a Team by ID.  Returns `null` when the ID is falsy or the row
   * does not exist.
   */
  load(id: string | null | undefined): Promise<Team | null> {
    if (!id) return Promise.resolve(null);
    return this.loader.load(id);
  }

  private async batchTeamsByIds(ids: readonly string[]): Promise<(Team | null)[]> {
    try {
      if (ids.length > 1 && process.env["NODE_ENV"] !== "production") {
        this.logger.debug(`batched ${ids.length} team lookups`);
      }
      // paranoid: false: an encounter or entry of a deleted team still shows it (BAD-475).
      const teams = await Team.findAll({ where: { id: { [Op.in]: [...ids] } }, paranoid: false });
      return reindexByKey(ids, teams, (t) => t.id);
    } catch (err) {
      this.logger.error(`batch team load failed for ${ids.length} ids`, err);
      throw err;
    }
  }
}
