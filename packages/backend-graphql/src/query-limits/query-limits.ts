import {
  DocumentNode,
  FragmentDefinitionNode,
  getNamedType,
  getNullableType,
  getVariableValues,
  GraphQLError,
  GraphQLSchema,
  isCompositeType,
  isListType,
  Kind,
  OperationDefinitionNode,
  SelectionSetNode,
} from "graphql";
import {
  ComplexityEstimator,
  ComplexityEstimatorArgs,
  fieldExtensionsEstimator,
  getComplexity,
} from "graphql-query-complexity";
import { ErrorCode } from "../utils/error-codes";

/**
 * Query size limits (BAD-487). Defaults leave headroom above the frontend's
 * heaviest operation; the measurement is in the BAD-487 pull request.
 */
export const DEFAULT_QUERY_MAX_DEPTH = 12;
export const DEFAULT_QUERY_MAX_COST = 100_000;

/**
 * Rows a list is assumed to return when the operation sets no page size. Lists
 * without one are mostly the children of one parent (a club's teams, a team's
 * players).
 */
export const DEFAULT_LIST_SIZE = 10;

export interface QueryLimits {
  maxDepth: number;
  maxCost: number;
}

/** Introspection (`__schema`, `__type`, `__typename`) is never counted: type generation reads it. */
const isIntrospectionField = (name: string) => name.startsWith("__");

/**
 * The number of nested field levels of the operation, leaves included:
 * `{ club { id } }` is 2. Fragments count where they are spread.
 */
export function operationDepth(document: DocumentNode, operation: OperationDefinitionNode): number {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }

  const depthOf = (selectionSet: SelectionSetNode | undefined, visiting: Set<string>): number => {
    let deepest = 0;
    for (const selection of selectionSet?.selections ?? []) {
      let depth = 0;
      if (selection.kind === Kind.FIELD) {
        if (isIntrospectionField(selection.name.value)) continue;
        depth = 1 + depthOf(selection.selectionSet, visiting);
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        depth = depthOf(selection.selectionSet, visiting);
      } else {
        const name = selection.name.value;
        const fragment = fragments.get(name);
        // Validation refuses unknown and cyclic fragments before this runs.
        if (!fragment || visiting.has(name)) continue;
        visiting.add(name);
        depth = depthOf(fragment.selectionSet, visiting);
        visiting.delete(name);
      }
      deepest = Math.max(deepest, depth);
    }
    return deepest;
  };

  return depthOf(operation.selectionSet, new Set());
}

const pageSizeOf = (args: Record<string, unknown>): number | undefined => {
  const take = args["take"];
  return typeof take === "number" && Number.isInteger(take) && take > 0 ? take : undefined;
};

/**
 * Cost ≈ the number of objects the API may load:
 * - a scalar or enum field costs nothing;
 * - an object costs 1 plus its fields;
 * - a list costs its page size (`take`, else {@link DEFAULT_LIST_SIZE}) times one item;
 * - a paged result (`{ count, rows }` with `take` on the paged field) scales its
 *   rows from the default size to its page size.
 * A field can set its own cost with `@Field({ complexity })`, which wins.
 */
const badmanEstimator: ComplexityEstimator = ({
  field,
  args,
  childComplexity,
}: ComplexityEstimatorArgs) => {
  if (isIntrospectionField(field.name)) return 0;
  if (!isCompositeType(getNamedType(field.type))) return 0;

  const take = pageSizeOf(args);
  if (isListType(getNullableType(field.type))) {
    return (take ?? DEFAULT_LIST_SIZE) * (1 + childComplexity);
  }
  if (take !== undefined) {
    return 1 + Math.ceil((childComplexity * take) / DEFAULT_LIST_SIZE);
  }
  return 1 + childComplexity;
};

export function operationCost(options: {
  schema: GraphQLSchema;
  document: DocumentNode;
  operationName?: string | null;
  variables?: Record<string, unknown>;
}): number {
  return getComplexity({
    schema: options.schema,
    query: options.document,
    operationName: options.operationName ?? undefined,
    variables: options.variables ?? {},
    estimators: [fieldExtensionsEstimator(), badmanEstimator],
  });
}

const tooComplex = (limit: "depth" | "cost", max: number, actual?: number) =>
  new GraphQLError(
    limit === "depth"
      ? `This query nests deeper than ${max} levels; split it into smaller queries`
      : `This query asks for too much data at once (limit ${max}); ask for smaller pages or fewer fields`,
    {
      extensions: {
        code: ErrorCode.QUERY_TOO_COMPLEX,
        limit,
        max,
        ...(actual !== undefined ? { actual } : {}),
        // Apollo Server answers a refusal from `didResolveOperation` with this status.
        http: { status: 400 },
      },
    }
  );

/**
 * Refuses an operation deeper or costlier than the limits with
 * `QUERY_TOO_COMPLEX`. Runs after validation and before any resolver.
 */
export function assertWithinQueryLimits(options: {
  schema: GraphQLSchema;
  document: DocumentNode;
  operation: OperationDefinitionNode;
  variables?: Record<string, unknown>;
  limits: QueryLimits;
}): void {
  const { schema, document, operation, limits } = options;
  const variables = options.variables ?? {};

  const depth = operationDepth(document, operation);
  if (depth > limits.maxDepth) {
    throw tooComplex("depth", limits.maxDepth, depth);
  }

  // Variables that do not fit the operation are refused by execution before any resolver runs.
  const coerced = getVariableValues(schema, operation.variableDefinitions ?? [], variables);
  if (coerced.errors) return;

  let cost: number;
  try {
    cost = operationCost({
      schema,
      document,
      operationName: operation.name?.value,
      variables,
    });
  } catch {
    // The walker gives up on operations with more than 10,000 nodes.
    throw tooComplex("cost", limits.maxCost);
  }
  if (cost > limits.maxCost) {
    throw tooComplex("cost", limits.maxCost, cost);
  }
}
