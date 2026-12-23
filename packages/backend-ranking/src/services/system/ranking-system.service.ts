import { RankingSystem } from "@badman/backend-database";
import { Injectable, Logger } from "@nestjs/common";

type CacheEntry<T> = { value: T; expiresAt: number };

const TTL_MS = 5 * 60 * 1000;

/**
 * Cached accessor for RankingSystem rows.
 *
 * Cache stores the FULL row by design. The table has ~30 small columns and
 * single-digit row cardinality org-wide, so memory cost is negligible.
 * Keying the cache by (id, attributesSubset) would defeat cross-consumer
 * sharing for the same id and is intentionally not supported. If a caller
 * needs a different projection or strictly fresh data, call
 * `RankingSystem.findByPk` / `findOne` directly.
 */
@Injectable()
export class RankingSystemService {
  private readonly logger = new Logger(RankingSystemService.name);

  private primaryCache: CacheEntry<RankingSystem | null> | null = null;
  private primaryInflight: Promise<RankingSystem | null> | null = null;

  private readonly byIdCache = new Map<string, CacheEntry<RankingSystem>>();
  private readonly byIdInflight = new Map<string, Promise<RankingSystem | null>>();

  /** Raised by invalidate(); a read only fills the cache if it did not change meanwhile. */
  private generation = 0;

  /**
   * Returns the row with primary=true, or null if none exists.
   * Memoized up to TTL_MS. Concurrent callers share one DB round trip.
   * Returns the full row (see class JSDoc).
   */
  async getPrimary(): Promise<RankingSystem | null> {
    const now = Date.now();
    if (this.primaryCache && now < this.primaryCache.expiresAt) {
      return this.primaryCache.value;
    }
    if (this.primaryInflight) {
      return this.primaryInflight;
    }

    this.logger.debug("RankingSystemService: getPrimary miss");

    const promise = this.readPrimary(this.generation).finally(() => {
      // After invalidate() a newer read may hold the slot; leave that one shared.
      if (this.primaryInflight === promise) {
        this.primaryInflight = null;
      }
    });
    this.primaryInflight = promise;
    return promise;
  }

  /**
   * Returns the row with the given id, or null if not found / id is falsy.
   * Memoized up to TTL_MS. Misses (not-found) are NOT cached.
   * Returns the full row (see class JSDoc).
   */
  async getById(id: string | null | undefined): Promise<RankingSystem | null> {
    if (!id) {
      return null;
    }
    const now = Date.now();
    const cached = this.byIdCache.get(id);
    if (cached && now < cached.expiresAt) {
      return cached.value;
    }
    const inflight = this.byIdInflight.get(id);
    if (inflight) {
      return inflight;
    }

    this.logger.debug(`RankingSystemService: getById miss (${id})`);

    const promise = this.readById(id, this.generation).finally(() => {
      if (this.byIdInflight.get(id) === promise) {
        this.byIdInflight.delete(id);
      }
    });
    this.byIdInflight.set(id, promise);
    return promise;
  }

  invalidate(): void {
    this.logger.debug("RankingSystemService: invalidate");
    this.generation++;
    this.primaryCache = null;
    this.byIdCache.clear();
    // Reads still in flight may return the row from before the change; new
    // callers start their own read instead of joining them.
    this.primaryInflight = null;
    this.byIdInflight.clear();
  }

  /** Reads the primary row; fills the cache unless invalidate() ran meanwhile. */
  private async readPrimary(generation: number): Promise<RankingSystem | null> {
    const value = await RankingSystem.findOne({ where: { primary: true } });
    if (generation === this.generation) {
      this.primaryCache = { value, expiresAt: Date.now() + TTL_MS };
    }
    return value;
  }

  /** Reads a row by id; fills the cache unless it is missing or invalidate() ran meanwhile. */
  private async readById(id: string, generation: number): Promise<RankingSystem | null> {
    const value = await RankingSystem.findByPk(id);
    if (value && generation === this.generation) {
      this.byIdCache.set(id, { value, expiresAt: Date.now() + TTL_MS });
    }
    return value;
  }
}
