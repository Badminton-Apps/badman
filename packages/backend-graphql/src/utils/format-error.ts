import { unwrapResolverError } from "@apollo/server/errors";
import { RequestContext } from "@badman/backend-logging";
import { HttpException, Logger } from "@nestjs/common";
import * as Sentry from "@sentry/nestjs";
import { GraphQLFormattedError } from "graphql";
import { ErrorCode } from "./error-codes";

/** Apollo's code for an error nobody classified. */
const UNCLASSIFIED = "INTERNAL_SERVER_ERROR";

export const INTERNAL_ERROR_MESSAGE = "Something went wrong";

export interface FormatErrorOptions {
  /**
   * Replace the message of an unclassified error with a generic one. Off until
   * the remaining plain `Error`s are classified (BAD-477): the frontend still
   * shows some of their messages today.
   */
  hideInternalMessages: boolean;
  logger?: Pick<Logger, "error">;
  /** Sends an unclassified error to Sentry; Sentry's own by default. */
  captureException?: (error: unknown) => unknown;
}

/**
 * The registry code for an HTTP error status, shared by GraphQL and REST.
 * `undefined` below 400: such a status is not an error (e.g. 202 "still
 * generating" on the CP download).
 */
export function errorCodeForStatus(status: number): ErrorCode | undefined {
  if (status < 400) return undefined;
  if (status === 401) return ErrorCode.UNAUTHENTICATED;
  if (status === 403) return ErrorCode.PERMISSION_DENIED;
  if (status === 404) return ErrorCode.NOT_FOUND;
  if (status === 429) return ErrorCode.RATE_LIMITED;
  if (status < 500) return ErrorCode.BAD_USER_INPUT;
  return ErrorCode.INTERNAL_ERROR;
}

/** The client-facing message of an HttpException, including validation messages. */
export function httpExceptionMessage(exception: HttpException): string {
  const response = exception.getResponse();
  if (typeof response === "string") return response;
  const message = (response as { message?: unknown }).message;
  if (typeof message === "string") return message;
  if (Array.isArray(message)) return message.join("; ");
  return exception.message;
}

/** The policies a `PolicyGuard` refusal names, shown to GraphQL and REST clients alike. */
export function refusedPolicies(exception: HttpException): string[] | undefined {
  const response = exception.getResponse();
  const policies =
    typeof response === "object" ? (response as { policies?: unknown }).policies : undefined;
  return Array.isArray(policies)
    ? policies.filter((p): p is string => typeof p === "string")
    : undefined;
}

/**
 * Apollo `formatError`: every error a client receives carries a registry code
 * (specs/041-s4-authorization-hygiene, FR-019, contracts/authorization.md).
 *
 * - A code the thrower set is kept (registry codes, Apollo's request errors).
 * - Nest HTTP exceptions get the code for their status.
 * - Anything else is `INTERNAL_ERROR`, carries the request id so a report
 *   can be found in the logs (BAD-473), and is logged here. Errors other than
 *   `HttpException`s also go to Sentry: field resolvers have no exception
 *   filter, so this is the only place their errors reach it, and Sentry skips
 *   an error the API's global filter already sent.
 */
export function createFormatError({
  hideInternalMessages,
  logger = new Logger("GraphQL"),
  captureException = (error: unknown) => Sentry.captureException(error),
}: FormatErrorOptions) {
  return (formatted: GraphQLFormattedError, error: unknown): GraphQLFormattedError => {
    const original = unwrapResolverError(error);

    const status = original instanceof HttpException ? original.getStatus() : undefined;
    const code = status === undefined ? undefined : errorCodeForStatus(status);
    if (original instanceof HttpException && code && code !== ErrorCode.INTERNAL_ERROR) {
      const policies = code === ErrorCode.PERMISSION_DENIED ? refusedPolicies(original) : undefined;

      return {
        message: httpExceptionMessage(original),
        ...(formatted.locations ? { locations: formatted.locations } : {}),
        ...(formatted.path ? { path: formatted.path } : {}),
        extensions: { code, ...(policies?.length ? { policies } : {}) },
      };
    }

    const thrownCode = formatted.extensions?.["code"];
    if (
      !(original instanceof HttpException) &&
      typeof thrownCode === "string" &&
      thrownCode !== UNCLASSIFIED
    ) {
      return formatted;
    }

    if (original instanceof Error) {
      logger.error(original.message, original.stack);
    } else {
      logger.error(String(original));
    }
    // An HttpException is an outcome the code chose (even a 5xx), not a crash: log it only.
    if (!(original instanceof HttpException)) captureException(original);

    const requestId = RequestContext.currentRequestId();
    const internal = { code: ErrorCode.INTERNAL_ERROR, ...(requestId ? { requestId } : {}) };

    if (hideInternalMessages) {
      return {
        message: INTERNAL_ERROR_MESSAGE,
        ...(formatted.locations ? { locations: formatted.locations } : {}),
        ...(formatted.path ? { path: formatted.path } : {}),
        extensions: internal,
      };
    }

    // Nest's HttpException transform adds the raw response and status; keep
    // only Apollo's debug stacktrace, which production turns off (BAD-470).
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { originalError, status: _status, ...extensions } = formatted.extensions ?? {};
    return { ...formatted, extensions: { ...extensions, ...internal } };
  };
}
