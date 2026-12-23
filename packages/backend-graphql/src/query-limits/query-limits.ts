import {
  DocumentNode,
  FragmentDefinitionNode,
  getNamedType,
  getNullableType,
  getVariableValues,
  GraphQLCompositeType,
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
import { listMaxTake } from "../utils/list.args";

/**
 * Query size limits (BAD-487). Defaults leave headroom above the frontend's
 * heaviest operation; the measurement is in the BAD-487 pull request.
 */
export const DEFAULT_QUERY_MAX_DEPTH = 12;
export const DEFAULT_QUERY_MAX_COST = 400_000;

/**
 * Rows a nested list (the children of one parent: a club's teams, a team's
 * players) is assumed to return when the operation sets no page size. A list on
 * the root type or a paged result without one returns every row, so it counts as
 * `listMaxTake()` rows.
 */
export const DEFAULT_LIST_SIZE = 10;

/**
 * Depth limit for `__schema` and `__type`. The introspection query type generation
 * sends is 15 levels deep; the limit leaves room for a graphql version that nests
 * `ofType` deeper. Deeper nesting only multiplies the answer, which the cost limit
 * stops.
 */
export const INTROSPECTION_MAX_DEPTH = 20;

export interface QueryLimits {
  maxDepth: number;
  maxCost: number;
}

/** `__typename` is free; `__schema` and `__type` have their own depth limit. */
const isTypename = (name: string) => name === "__typename";
const isIntrospectionRoot = (name: string) => name === "__schema" || name === "__type";

export interface OperationDepths {
  /** Nested field levels outside introspection, leaves included: `{ club { id } }` is 2. */
  depth: number;
  /** The same for `__schema` and `__type` selections, counted from the root. */
  introspectionDepth: number;
}

/** Fragments count where they are spread. */
export function operationDepths(
  document: DocumentNode,
  operation: OperationDefinitionNode
): OperationDepths {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }

  const depthOf = (
    selectionSet: SelectionSetNode | undefined,
    visiting: Set<string>,
    inIntrospection: boolean
  ): OperationDepths => {
    const deepest: OperationDepths = { depth: 0, introspectionDepth: 0 };
    const take = (found: OperationDepths) => {
      deepest.depth = Math.max(deepest.depth, found.depth);
      deepest.introspectionDepth = Math.max(deepest.introspectionDepth, found.introspectionDepth);
    };
    for (const selection of selectionSet?.selections ?? []) {
      if (selection.kind === Kind.FIELD) {
        const name = selection.name.value;
        if (isTypename(name)) continue;
        const introspection = inIntrospection || isIntrospectionRoot(name);
        const below = depthOf(selection.selectionSet, visiting, introspection);
        take(
          introspection
            ? { depth: 0, introspectionDepth: 1 + below.introspectionDepth }
            : {
                depth: 1 + below.depth,
                introspectionDepth: below.introspectionDepth && 1 + below.introspectionDepth,
              }
        );
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        take(depthOf(selection.selectionSet, visiting, inIntrospection));
      } else {
        const name = selection.name.value;
        const fragment = fragments.get(name);
        // Validation refuses unknown and cyclic fragments before this runs.
        if (!fragment || visiting.has(name)) continue;
        visiting.add(name);
        take(depthOf(fragment.selectionSet, visiting, inIntrospection));
        visiting.delete(name);
      }
    }
    return deepest;
  };

  return depthOf(operation.selectionSet, new Set(), false);
}

/** The nesting depth outside introspection, see {@link operationDepths}. */
export function operationDepth(document: DocumentNode, operation: OperationDefinitionNode): number {
  return operationDepths(document, operation).depth;
}

const pageSizeOf = (args: Record<string, unknown>): number | undefined => {
  const take = args["take"];
  return typeof take === "number" && Number.isInteger(take) && take > 0 ? take : undefined;
};

/**
 * Cost ≈ the number of objects the API may load:
 * - a scalar or enum field costs nothing;
 * - an object costs 1 plus its fields;
 * - a list costs its page size times one item. Without `take`, a list on the root
 *   type counts `listMaxTake()` rows (it returns every row), a nested list
 *   {@link DEFAULT_LIST_SIZE};
 * - a paged result (`{ count, rows }`, `take` on the paged field) costs its page
 *   size (`take`, else `listMaxTake()`) times one row.
 * Introspection counts like any other field. A field can set its own cost with
 * `@Field({ complexity })`, which wins.
 */
const badmanEstimator =
  (rootTypes: ReadonlySet<GraphQLCompositeType | null | undefined>): ComplexityEstimator =>
  ({ type, field, args, childComplexity }: ComplexityEstimatorArgs) => {
    if (!isCompositeType(getNamedType(field.type))) return 0;

    const take = pageSizeOf(args);
    if (isListType(getNullableType(field.type))) {
      const rows = take ?? (rootTypes.has(type) ? listMaxTake() : DEFAULT_LIST_SIZE);
      return rows * (1 + childComplexity);
    }
    if (field.args.some((arg) => arg.name === "take")) {
      // The rows were counted at the nested default size; scale them to the page size.
      return 1 + Math.ceil((childComplexity * (take ?? listMaxTake())) / DEFAULT_LIST_SIZE);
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
    estimators: [
      fieldExtensionsEstimator(),
      badmanEstimator(new Set([options.schema.getQueryType(), options.schema.getMutationType()])),
    ],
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

  const { depth, introspectionDepth } = operationDepths(document, operation);
  if (depth > limits.maxDepth) {
    throw tooComplex("depth", limits.maxDepth, depth);
  }
  if (introspectionDepth > INTROSPECTION_MAX_DEPTH) {
    throw tooComplex("depth", INTROSPECTION_MAX_DEPTH, introspectionDepth);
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
