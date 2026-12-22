import Joi from "joi";

/** The log levels `LOG_LEVEL` accepts: winston's npm levels, most severe first. */
export const LOG_LEVELS = ["error", "warn", "info", "http", "verbose", "debug", "silly"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const configSchema = Joi.object({
  // default values
  NODE_ENV: Joi.string()
    .valid("development", "production", "test", "staging")
    .default("development"),

  DB_STORAGE: Joi.string().optional(),
  // "beta" was renamed to "staging"; consider removing "beta" later.
  DB_IP: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  DB_PORT: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.number().required(),
    otherwise: Joi.number().optional(),
  }),
  DB_DATABASE: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  DB_USER: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  DB_PASSWORD: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  DB_DIALECT: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  DB_SSL: Joi.boolean().optional(),
  DB_CACHE: Joi.boolean().default(false),
  DB_LOGGING: Joi.boolean().optional(),
  DB_SLOW_QUERY_MS: Joi.number().integer().min(0).optional(),
  // Connection pool per process (BAD-413). The sum over all services must stay
  // below the server's max_connections; per-service values are in
  // specs/040-s2-slow-queries/plan.md.
  // A blank value means the default. Times below a second are refused: the pool
  // treats 0 as "use 30 s".
  DB_POOL_MAX: Joi.number().integer().min(1).empty("").optional(),
  DB_POOL_MIN: Joi.number().integer().min(0).empty("").optional(),
  DB_POOL_IDLE_MS: Joi.number().integer().min(1000).empty("").optional(),
  DB_POOL_ACQUIRE_MS: Joi.number().integer().min(1000).empty("").optional(),
  ENTER_SCORES_ENABLED: Joi.boolean().optional(),
  HANG_BEFORE_BROWSER_CLEANUP: Joi.boolean().optional(),
  VISUAL_SYNC_ENABLED: Joi.boolean().optional(),
  ENROLLMENT_VALIDATION_DEFAULT_ENABLED: Joi.boolean().optional().default(false),
  VISUAL_FORCE_CACHE_DEV: Joi.string().valid("true", "false").default("true"),
  REDIS_DATABASE: Joi.number().integer().optional(),
  REDIS_HOST: Joi.when("DB_CACHE", {
    is: true,
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  REDIS_PORT: Joi.when("DB_CACHE", {
    is: true,
    then: Joi.number().integer().min(1).max(65535).required(),
    otherwise: Joi.number().integer().min(1).max(65535).optional(),
  }),
  QUEUE_DB: Joi.when("DB_CACHE", {
    is: true,
    then: Joi.number().integer().required(),
    otherwise: Joi.number().integer().optional(),
  }),
  QUEUE_LOCK_DURATION_MS: Joi.number().integer().min(10000).optional(),
  QUEUE_LOCK_RENEW_TIME_MS: Joi.number().integer().min(5000).optional(),
  QUEUE_MAX_STALLED_COUNT: Joi.number().integer().min(1).optional(),
  /** Max time a single job may run; after this it fails with a timeout so the queue does not get blocked. */
  QUEUE_JOB_TIMEOUT_MS: Joi.number().integer().min(60000).optional(),

  CLIENT_URL: Joi.string().uri().required(),
  LOGTAIL_TOKEN: Joi.string().optional(),
  /** Log level; defaults to `info` in production and `debug` elsewhere (spec 041, FR-038). */
  LOG_LEVEL: Joi.string()
    .valid(...LOG_LEVELS)
    .empty("")
    .optional(),
  SENTRY_DSN: Joi.when("NODE_ENV", {
    is: "production",
    then: Joi.string().uri().optional(),
    otherwise: Joi.string().optional().allow(""),
  }),
  AUTH0_ISSUER_URL: Joi.string().uri().required(),
  AUTH0_AUDIENCE: Joi.string().required(),
  MAIL_ENABLED: Joi.boolean().default(false),
  MAIL_PASS: Joi.when("MAIL_ENABLED", {
    is: true,
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  MAIL_USER: Joi.when("MAIL_ENABLED", {
    is: true,
    then: Joi.string()
      .email({ tlds: { allow: false } })
      .required(),
    otherwise: Joi.string()
      .email({ tlds: { allow: false } })
      .optional(),
  }),
  MAIL_HOST: Joi.when("MAIL_ENABLED", {
    is: true,
    then: Joi.string().hostname().required(),
    otherwise: Joi.string().hostname().optional(),
  }),
  MAIL_SUBJECT_PREFIX: Joi.when("MAIL_ENABLED", {
    is: true,
    then: Joi.string().optional(),
    otherwise: Joi.string().optional(),
  }),
  DEV_EMAIL_DESTINATION: Joi.string()
    .email({ tlds: { allow: false } })
    .optional(),
  MAIL_PROVIDER: Joi.string().valid("smtp", "resend").default("smtp"),
  RESEND_API_KEY: Joi.string().optional(),
  /**
   * DEV ONLY - Forbidden in production/staging. When true AND NODE_ENV=development only:
   * queue-job accepts unauthenticated requests (no JWT). Uses DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID.
   */
  DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging"),
    then: Joi.forbidden().messages({
      "any.unknown":
        "DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH must not be set when NODE_ENV is production or staging.",
    }),
    otherwise: Joi.boolean().optional(),
  }),
  /**
   * DEV ONLY - Forbidden in production/staging. Player UUID to impersonate for unauthenticated
   * queue-job when DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH is set. Must have change:job permission.
   */
  DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging"),
    then: Joi.forbidden().messages({
      "any.unknown":
        "DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID must not be set when NODE_ENV is production or staging.",
    }),
    otherwise: Joi.string().uuid().optional(),
  }),
  PUSH_ENABLED: Joi.boolean().default(false),
  VAPID_PRIVATE_KEY: Joi.when("PUSH_ENABLED", {
    is: true,
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  VAPID_PUBLIC_KEY: Joi.when("PUSH_ENABLED", {
    is: true,
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  // Visual
  VR_CHANGE_DATES: Joi.boolean().optional(),
  VR_ACCEPT_ENCOUNTERS: Joi.boolean().optional(),

  VR_API: Joi.string().uri().required(),
  VR_API_USER: Joi.string().optional(),
  VR_API_PASS: Joi.string().optional(),

  TWIZZIT_API: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  TWIZZIT_API_USER: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  TWIZZIT_API_PASS: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),

  CP_PASS: Joi.string().optional(),
  GH_TOKEN_CP: Joi.string().optional(),
  GITHUB_REPO_OWNER: Joi.string().optional(),
  GITHUB_REPO_NAME: Joi.string().optional(),
  CP_CALLBACK_URL: Joi.string().optional(),
  CP_WEBHOOK_SECRET: Joi.string().optional(),

  // Personal data and API exposure (BAD-470). See .env.example.
  // Each entry exactly an origin (scheme, host, optional non-default port), as browsers send it.
  CORS_ORIGINS: Joi.string()
    .allow("")
    .optional()
    .custom((value: string, helpers) => {
      const entries = value
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0);
      for (const entry of entries) {
        let origin: string | undefined;
        try {
          origin = new URL(entry).origin;
        } catch {
          origin = undefined;
        }
        if (origin !== entry) {
          return helpers.message({
            custom: `CORS_ORIGINS entry "${entry}" must be an origin such as https://app.example`,
          });
        }
      }
      return value;
    }),
  GRAPHQL_INTROSPECTION: Joi.boolean().empty("").optional(),
  LIST_MAX_TAKE: Joi.number().integer().min(1).empty("").optional(),

  // Request limits (BAD-487). See .env.example.
  GRAPHQL_MAX_DEPTH: Joi.number().integer().min(1).empty("").optional(),
  GRAPHQL_MAX_COST: Joi.number().integer().min(1).empty("").optional(),
  // off: no counting; log (default): warn only; enforce: answer 429.
  RATE_LIMIT_MODE: Joi.string().valid("off", "log", "enforce").empty("").optional(),
  RATE_LIMIT_MAX: Joi.number().integer().min(1).empty("").optional(),
  RATE_LIMIT_WINDOW_MS: Joi.number().integer().min(1000).empty("").optional(),
  RATE_LIMIT_FRONTEND_MAX: Joi.number().integer().min(1).empty("").optional(),
  // A shared secret: long enough that it cannot be guessed.
  RATE_LIMIT_FRONTEND_KEY: Joi.string().min(32).empty("").optional(),
  TRUST_PROXY_HOPS: Joi.number().integer().min(0).empty("").optional(),

  APOLLO_GRAPH_REF: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),

  RENDER_API_KEY: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().required(),
    otherwise: Joi.string().optional(),
  }),
  RENDER_API_URL: Joi.when("NODE_ENV", {
    is: Joi.valid("production", "staging", "beta"),
    then: Joi.string().uri().required(),
    otherwise: Joi.string().uri().optional(),
  }),
  RENDER_WAIT_TIME: Joi.number().integer().optional().default(2_100_000),
});

export const load = () => ({
  DB_CACHE: process.env?.["DB_CACHE"] === "true",
  DB_LOGGING: process.env?.["DB_LOGGING"] === "true",
  MAIL_ENABLED: process.env?.["MAIL_ENABLED"] === "true",
  PUSH_ENABLED: process.env?.["PUSH_ENABLED"] === "true",
  VR_CHANGE_DATES: process.env?.["VR_CHANGE_DATES"] === "true",
  VR_ACCEPT_ENCOUNTERS: process.env?.["VR_ACCEPT_ENCOUNTERS"] === "true",
  VISUAL_SYNC_ENABLED: process.env?.["VISUAL_SYNC_ENABLED"] === "true",
  ENROLLMENT_VALIDATION_DEFAULT_ENABLED:
    process.env?.["ENROLLMENT_VALIDATION_DEFAULT_ENABLED"] === "true",
});

export type ConfigType = {
  NODE_ENV: "development" | "production" | "test" | "staging";
  DB_STORAGE?: string;
  DB_IP?: string;
  DB_PORT?: number;
  DB_DATABASE?: string;
  DB_USER?: string;
  DB_PASSWORD?: string;
  DB_DIALECT?: string;
  DB_SSL?: boolean;
  DB_CACHE: boolean;
  DB_LOGGING?: boolean;
  DB_SLOW_QUERY_MS?: number;
  DB_POOL_MAX?: number;
  DB_POOL_MIN?: number;
  DB_POOL_IDLE_MS?: number;
  DB_POOL_ACQUIRE_MS?: number;
  REDIS_DATABASE?: number;
  REDIS_HOST?: string;
  REDIS_PORT?: number;
  REDIS_PASSWORD?: string;
  QUEUE_DB: number;
  QUEUE_LOCK_DURATION_MS?: number;
  QUEUE_LOCK_RENEW_TIME_MS?: number;
  QUEUE_MAX_STALLED_COUNT?: number;
  QUEUE_JOB_TIMEOUT_MS?: number;
  CLIENT_URL: string;
  LOGTAIL_TOKEN?: string;
  LOG_LEVEL?: LogLevel;
  AUTH0_ISSUER_URL: string;
  AUTH0_AUDIENCE: string;
  VISUAL_SYNC_ENABLED: boolean;
  ENROLLMENT_VALIDATION_DEFAULT_ENABLED: boolean;
  VISUAL_FORCE_CACHE_DEV: string;
  ENTER_SCORES_ENABLED: boolean;
  HANG_BEFORE_BROWSER_CLEANUP: boolean;
  MAIL_ENABLED: boolean;
  MAIL_PASS?: string;
  MAIL_USER?: string;
  MAIL_HOST?: string;
  MAIL_SUBJECT_PREFIX?: string;
  DEV_EMAIL_DESTINATION?: string;
  MAIL_PROVIDER?: string;
  RESEND_API_KEY?: string;
  /** @deprecated DEV ONLY - never set in production. Allows unauthenticated queue-job when NODE_ENV=development. */
  DEV_ONLY_ALLOW_QUEUE_JOB_WITHOUT_AUTH?: boolean;
  /** @deprecated DEV ONLY - Player UUID to impersonate for unauthenticated queue-job. */
  DEV_ONLY_QUEUE_JOB_AS_PLAYER_ID?: string;
  PUSH_ENABLED: boolean;
  MAX_CONCURRENT_WORKER_JOBS: number;
  VAPID_PRIVATE_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VR_CHANGE_DATES: boolean;
  VR_ACCEPT_ENCOUNTERS: boolean;
  VR_API: string;
  VR_API_USER: string;
  VR_API_PASS: string;
  TWIZZIT_API: string;
  TWIZZIT_API_USER: string;
  TWIZZIT_API_PASS: string;
  CP_PASS?: string;
  GH_TOKEN_CP?: string;
  GITHUB_REPO_OWNER?: string;
  GITHUB_REPO_NAME?: string;
  CP_CALLBACK_URL?: string;
  CP_WEBHOOK_SECRET?: string;
  APOLLO_GRAPH_REF?: string;
  CORS_ORIGINS?: string;
  GRAPHQL_INTROSPECTION?: boolean;
  LIST_MAX_TAKE?: number;
  GRAPHQL_MAX_DEPTH?: number;
  GRAPHQL_MAX_COST?: number;
  RATE_LIMIT_MODE?: "off" | "log" | "enforce";
  RATE_LIMIT_MAX?: number;
  RATE_LIMIT_WINDOW_MS?: number;
  RATE_LIMIT_FRONTEND_MAX?: number;
  RATE_LIMIT_FRONTEND_KEY?: string;
  TRUST_PROXY_HOPS?: number;
  RENDER_API_KEY: string;
  RENDER_API_URL: string;
  RENDER_WAIT_TIME?: number;
  WORKER_IDLE_TIMEOUT_MS?: number;
};
