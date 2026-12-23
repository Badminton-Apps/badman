import type { ApolloServerPlugin } from "@apollo/server";
import { assertWithinQueryLimits, QueryLimits } from "./query-limits";

/**
 * Refuses operations over the depth or cost limit with `QUERY_TOO_COMPLEX`
 * (HTTP 400), after validation and before any resolver runs (BAD-487).
 */
export function queryLimitsPlugin(limits: QueryLimits): ApolloServerPlugin {
  return {
    async requestDidStart() {
      return {
        async didResolveOperation({ schema, document, operation, request }) {
          // Apollo refuses a document without the requested operation before this hook.
          if (!operation) return;
          assertWithinQueryLimits({
            schema,
            document,
            operation,
            variables: request.variables ?? {},
            limits,
          });
        },
      };
    },
  };
}
