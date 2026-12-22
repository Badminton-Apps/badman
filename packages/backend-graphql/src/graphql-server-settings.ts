import {
  DEFAULT_QUERY_MAX_COST,
  DEFAULT_QUERY_MAX_DEPTH,
  QueryLimits,
} from "./query-limits/query-limits";

/** Environments that serve real users: they get the closed settings. */
const DEPLOYED_ENVIRONMENTS = ["production", "staging"];

export interface GraphqlServerSettingsInput {
  /** `NODE_ENV`. */
  env?: string;
  /** `GRAPHQL_INTROSPECTION`; unset keeps introspection on. */
  introspection?: boolean | string;
  /** `GRAPHQL_MAX_DEPTH`; unset keeps the default. */
  maxDepth?: number | string;
  /** `GRAPHQL_MAX_COST`; unset keeps the default. */
  maxCost?: number | string;
}

export interface GraphqlServerSettings {
  introspection: boolean;
  /** Stack traces in error responses (Apollo Server 5 ignores `debug`). */
  includeStacktraceInErrorResponses: boolean;
  /** Whether usage reporting sends the request variables (they can hold personal data). */
  sendVariableValues: { none: true };
  /** Depth and cost limits for every operation (BAD-487). */
  queryLimits: QueryLimits;
}

const asBoolean = (value: boolean | string | undefined): boolean | undefined => {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
};

const asPositiveInteger = (value: number | string | undefined): number | undefined => {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

/**
 * The GraphQL settings that differ between a deployed API and a local one (BAD-470).
 *
 * Introspection stays on unless `GRAPHQL_INTROSPECTION=false`: the frontend build reads the
 * schema from the API it is built against, so turning it off on a deployed API needs the
 * frontend to get its schema another way first.
 */
export function graphqlServerSettings({
  env,
  introspection,
  maxDepth,
  maxCost,
}: GraphqlServerSettingsInput): GraphqlServerSettings {
  const deployed = DEPLOYED_ENVIRONMENTS.includes(env ?? "");
  return {
    introspection: asBoolean(introspection) ?? true,
    includeStacktraceInErrorResponses: !deployed,
    sendVariableValues: { none: true },
    queryLimits: {
      maxDepth: asPositiveInteger(maxDepth) ?? DEFAULT_QUERY_MAX_DEPTH,
      maxCost: asPositiveInteger(maxCost) ?? DEFAULT_QUERY_MAX_COST,
    },
  };
}
