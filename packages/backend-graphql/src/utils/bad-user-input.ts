import { GraphQLError } from "graphql";
import { ErrorCode } from "./error-codes";

/**
 * A `BAD_USER_INPUT` refusal: the caller sent input the operation cannot use.
 * `field` names the argument or input field, so a client can show the message
 * next to it.
 */
export function badUserInput(message: string, field?: string): GraphQLError {
  return new GraphQLError(message, {
    extensions: { code: ErrorCode.BAD_USER_INPUT, ...(field ? { field } : {}) },
  });
}
