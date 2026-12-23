import { Rule, Team } from "@badman/backend-database";
import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";
import { ValidationRule } from "./_rule.base";

/**
 * The settings of a rule, stored in `system.Rules.meta`. `activated` on the row switches a rule
 * on or off for everyone; these lists switch it for one user, team or club. A switch-off for a
 * user, team or club wins over everything else (BAD-452).
 *
 * `blocking`: the rule's errors block saving instead of only being reported (BAD-452). Off by
 * default. `notBlockingForClubs`: clubs for which a blocking rule only reports its errors, so
 * Badminton Vlaanderen can lift a block for one club while its data is being corrected.
 */
export type RuleMeta = {
  activatedForUsers: string[];
  activatedForTeams: string[];
  activatedForClubs: string[];

  deactivatedForUsers: string[];
  deactivatedForTeams: string[];
  deactivatedForClubs: string[];

  blocking?: boolean;
  notBlockingForClubs?: string[];
};

export type ValidationRunFor = {
  playerId?: string;
  teamId?: string;
  clubId?: string;
};

type ruleType<T, V> = new () => ValidationRule<
  T,
  Partial<{
    valid: boolean;
    errors?: V[];
    warnings?: V[];
  }> &
    Partial<T>
>;

/** What `validate` returns: the data it validated, plus the outcome. */
export type ValidationOutcome<T, V> = Partial<{
  valid: boolean;
  errors?: V[];
  warnings?: V[];
  validators?: string[];
  blocked?: boolean;
}> &
  Partial<T>;

@Injectable()
export abstract class ValidationService<T, V> implements OnApplicationBootstrap {
  private readonly logger = new Logger(ValidationService.name);
  private rules: Map<string, ruleType<T, V>> = new Map();
  private ruleCache: Map<string, Rule[]> = new Map();
  // Bumped by clearRules and clearCache, so a read that started before a clear does not put
  // the old settings back in the cache (BAD-452).
  private ruleCacheGeneration = 0;
  private cacheTimeout = 300000; // 5 minutes cache (increased from 30 seconds)
  private lastCacheTime = 0;
  private lastCleanupTime = 0;
  private cleanupInterval = 30000; // 30 seconds between cache cleanups

  // Add data caching to prevent expensive fetchData calls
  private dataCache: Map<string, { data: T; timestamp: number }> = new Map();
  private dataCacheTimeout = 60000; // 1 minute cache for data
  private readonly MAX_DATA_CACHE_SIZE = 100;

  // Add validation result caching
  private validationCache: Map<string, { result: ValidationOutcome<T, V>; timestamp: number }> =
    new Map();
  private validationCacheTimeout = 30000; // 30 seconds cache for validation results
  private readonly MAX_VALIDATION_CACHE_SIZE = 200;

  abstract onApplicationBootstrap(): Promise<void>;
  abstract group: string;

  abstract fetchData(args?: unknown): Promise<T>;

  private async getCachedData(args: unknown): Promise<T> {
    this.maybeCleanupCaches();
    const cacheKey = this.generateDataCacheKey(args);
    const cachedData = this.dataCache.get(cacheKey);

    if (cachedData && this.isDataCacheValid(cachedData.timestamp)) {
      return cachedData.data;
    }

    // Fetch fresh data
    const data = await this.fetchData(args);

    // Evict oldest entries if at capacity, then cache the data
    this.evictOldestUntilUnderLimit(this.dataCache, this.MAX_DATA_CACHE_SIZE);
    this.dataCache.set(cacheKey, {
      data,
      timestamp: Date.now(),
    });

    return data;
  }

  async registerRule(
    rule: ruleType<T, V>,
    args?: { meta?: object; activated?: boolean }
  ): Promise<void> {
    // find or create rule
    await Rule.findOrCreate({
      where: {
        group: this.group,
        name: rule.name,
      },
      defaults: {
        group: this.group,
        name: rule.name,
        description: rule.prototype.constructor.description,
        activated: args?.activated ?? true,
        meta: {
          ...defaultRuleMeta(),
          ...(args?.meta ?? {}),
        },
      },
    });

    this.rules.set(`${this.group}_${rule.name}`, rule);
  }

  async clearRules(): Promise<void> {
    this.rules.clear();
    this.ruleCache.clear();
    this.ruleCacheGeneration++;
    this.lastCacheTime = 0;
  }

  async clearCache(): Promise<void> {
    this.ruleCache.clear();
    this.ruleCacheGeneration++;
    this.dataCache.clear();
    this.validationCache.clear();
    this.lastCacheTime = 0;
  }

  private generateDataCacheKey(args: unknown): string {
    return JSON.stringify(args);
  }

  private generateValidationCacheKey(
    args: unknown,
    runFor?: { playerId?: string; teamId?: string; clubId?: string }
  ): string {
    return JSON.stringify({ args, runFor });
  }

  private isDataCacheValid(timestamp: number): boolean {
    return Date.now() - timestamp < this.dataCacheTimeout;
  }

  private isValidationCacheValid(timestamp: number): boolean {
    return Date.now() - timestamp < this.validationCacheTimeout;
  }

  private evictOldestUntilUnderLimit<K, V extends { timestamp: number }>(
    cache: Map<K, V>,
    maxSize: number
  ): void {
    if (cache.size < maxSize) return;
    const entries = Array.from(cache.entries());
    entries.sort((a, b) => a[1].timestamp - b[1].timestamp);
    const toDelete = entries.length - maxSize + 1;
    for (let i = 0; i < toDelete; i++) {
      cache.delete(entries[i][0]);
    }
  }

  private cleanupExpiredCaches(): void {
    const now = Date.now();

    // Clean up data cache
    for (const [key, value] of this.dataCache.entries()) {
      if (now - value.timestamp >= this.dataCacheTimeout) {
        this.dataCache.delete(key);
      }
    }

    // Clean up validation cache
    for (const [key, value] of this.validationCache.entries()) {
      if (now - value.timestamp >= this.validationCacheTimeout) {
        this.validationCache.delete(key);
      }
    }
  }

  private maybeCleanupCaches(): void {
    const now = Date.now();
    if (now - this.lastCleanupTime >= this.cleanupInterval) {
      this.cleanupExpiredCaches();
      this.lastCleanupTime = now;
    }
  }

  private async getCachedRules(): Promise<Rule[]> {
    const now = Date.now();
    const cacheKey = this.group;

    // Check if cache is still valid
    if (this.ruleCache.has(cacheKey) && now - this.lastCacheTime < this.cacheTimeout) {
      return this.ruleCache.get(cacheKey) || [];
    }

    // Fetch fresh rules from database
    const generation = this.ruleCacheGeneration;
    const configuredRules = await Rule.findAll({
      where: {
        group: this.group,
      },
    });

    // Update cache, unless the cache was cleared while reading
    if (generation === this.ruleCacheGeneration) {
      this.ruleCache.set(cacheKey, configuredRules);
      this.lastCacheTime = now;
    }

    return configuredRules;
  }

  /**
   * Whether any rule of this group blocks for the user, team or club, without fetching data or
   * validating. Lets a save skip the validation when nothing can block it.
   */
  async anyRuleBlocks(runFor?: ValidationRunFor): Promise<boolean> {
    const configuredRules = await this.getCachedRules();
    const resolved = await this.withClub(runFor);
    return this.rulesFor(configuredRules, resolved).some(
      (r) => this.rules.has(`${this.group}_${r.name}`) && this.blocksFor(r, resolved)
    );
  }

  /** Fills in the club of the team when only the team is given. */
  private async withClub(runFor?: ValidationRunFor): Promise<ValidationRunFor | undefined> {
    if (!runFor?.teamId || runFor.clubId) return runFor;
    const team = await Team.findByPk(runFor.teamId, { attributes: ["clubId"] });
    return { ...runFor, clubId: team?.clubId };
  }

  /**
   * The rules that run for this user, team or club: the active ones and the ones switched on
   * for them, minus the ones switched off for them (BAD-452: the switch-off used to apply to
   * inactive rules only, so an active rule could not be switched off for one club).
   */
  private rulesFor(configuredRules: Rule[], runFor?: ValidationRunFor): Rule[] {
    return configuredRules.filter((r) => {
      const meta = ruleMeta(r);
      const switchedOn =
        (runFor?.playerId && meta.activatedForUsers.includes(runFor.playerId)) ||
        (runFor?.teamId && meta.activatedForTeams.includes(runFor.teamId)) ||
        (runFor?.clubId && meta.activatedForClubs.includes(runFor.clubId));
      const switchedOff =
        (runFor?.playerId && meta.deactivatedForUsers.includes(runFor.playerId)) ||
        (runFor?.teamId && meta.deactivatedForTeams.includes(runFor.teamId)) ||
        (runFor?.clubId && meta.deactivatedForClubs.includes(runFor.clubId));

      return (r.activated || !!switchedOn) && !switchedOff;
    });
  }

  /** The rules this service registered, for the admin screen (BAD-452). */
  registeredRules(): { name: string; description: string; canBlock: boolean }[] {
    return [...this.rules.values()].map((rule) => ({
      name: rule.name,
      description: (rule as unknown as typeof ValidationRule).description,
      canBlock: (rule as unknown as typeof ValidationRule).canBlock !== false,
    }));
  }

  private blocksFor(rule: Rule, runFor?: ValidationRunFor): boolean {
    const meta = ruleMeta(rule);
    if (meta.blocking !== true) return false;
    const ruleClass = this.rules.get(`${this.group}_${rule.name}`) as
      | (typeof ValidationRule & { canBlock?: boolean })
      | undefined;
    if (ruleClass?.canBlock === false) return false;
    return !(runFor?.clubId && meta.notBlockingForClubs?.includes(runFor.clubId));
  }

  async validate(args: unknown, runFor?: ValidationRunFor): Promise<ValidationOutcome<T, V>> {
    this.maybeCleanupCaches();
    // Check validation cache first
    const validationCacheKey = this.generateValidationCacheKey(args, runFor);
    const cachedValidation = this.validationCache.get(validationCacheKey);

    if (cachedValidation && this.isValidationCacheValid(cachedValidation.timestamp)) {
      return cachedValidation.result;
    }

    const configuredRules = await this.getCachedRules();

    runFor = await this.withClub(runFor);

    const activatedRules = this.rulesFor(configuredRules, runFor);

    this.logger.debug(`Found ${activatedRules.length} rules for group ${this.group}`);

    // fetch all rules for the group
    const runnable = activatedRules.filter((r) => this.rules.has(`${this.group}_${r.name}`));
    const validators = runnable.map((r) => {
      const rule = this.rules.get(`${this.group}_${r.name}`);

      if (!rule) {
        throw new Error(`Rule ${r.name} not found`);
      }

      return new rule();
    });

    // fetch data using cache
    const data = await this.getCachedData(args);

    // get all errors and warnings from the validators in parallel
    const results = await Promise.all(validators.map((v) => v.validate(data)));

    // The errors of a rule that blocks for this club carry `blocking: true`; the others are
    // left as the rule returned them. Warnings never block.
    const errors = results.flatMap((r, i) => {
      const ruleErrors = (r.errors ?? []).filter((e) => !!e);
      return this.blocksFor(runnable[i], runFor)
        ? ruleErrors.map((e) => ({ ...e, blocking: true }) as V)
        : ruleErrors;
    }) as V[];
    const warnings = results
      ?.map((r) => r.warnings)
      ?.flat(1)
      ?.filter((e) => !!e) as V[];

    const result = {
      valid: errors.length === 0,
      blocked: errors.some((e) => (e as { blocking?: boolean }).blocking === true),
      errors: errors,
      warnings: warnings,
      validators: validators?.map((v) => v.constructor.name),
      ...(data as T),
    };

    // Evict oldest entries if at capacity, then cache the validation result
    this.evictOldestUntilUnderLimit(this.validationCache, this.MAX_VALIDATION_CACHE_SIZE);
    this.validationCache.set(validationCacheKey, {
      result,
      timestamp: Date.now(),
    });

    return result;
  }
}

/** The settings of a rule nobody changed: runs for everyone it is activated for, never blocks. */
export const defaultRuleMeta = (): Required<RuleMeta> => ({
  activatedForUsers: [],
  activatedForTeams: [],
  activatedForClubs: [],
  deactivatedForUsers: [],
  deactivatedForTeams: [],
  deactivatedForClubs: [],
  blocking: false,
  notBlockingForClubs: [],
});

/** The settings stored on a rule's row, with the defaults for what is missing. */
export const ruleMeta = (rule: Pick<Rule, "meta"> | undefined): Required<RuleMeta> => ({
  ...defaultRuleMeta(),
  ...((rule?.meta ?? {}) as Partial<RuleMeta>),
});
