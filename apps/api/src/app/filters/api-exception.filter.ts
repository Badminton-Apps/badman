import {
  ErrorCode,
  errorCodeForStatus,
  httpExceptionMessage,
  refusedPolicies,
} from "@badman/backend-graphql";
import { RequestContext } from "@badman/backend-logging";
import { isDeployedEnvironment } from "@badman/utils";
import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpServer,
  HttpStatus,
  IntrinsicException,
  Logger,
} from "@nestjs/common";
import { captureException } from "@sentry/nestjs";
import { SentryGlobalFilter } from "@sentry/nestjs/setup";

const SILENCED_CODES = new Set([
  "ERR_STREAM_PREMATURE_CLOSE",
  "ERR_STREAM_DESTROYED",
  "FST_ERR_REQ_ABORTED",
]);

function getCode(err: unknown): string | undefined {
  if (err && typeof err === "object" && "code" in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

const INTERNAL_SERVER_ERROR_MESSAGE = "Internal server error";

/** The request id for an error body, so a report can be found in the logs (BAD-473). */
function requestIdField(): { requestId?: string } {
  const requestId = RequestContext.currentRequestId();
  return requestId ? { requestId } : {};
}

/**
 * The API's global exception filter, on top of SentryGlobalFilter.
 *
 * - Client-disconnect errors are dropped: the response is already aborted, so
 *   there is nothing to log or report.
 * - GraphQL: unexpected errors go to Sentry and are rethrown to `formatError`,
 *   which logs them and gives them a code. Logging them here too would log
 *   every error twice.
 * - REST errors get the same registry codes as GraphQL, as
 *   `{ statusCode, code, message, requestId }` plus `policies` for a refusal
 *   (specs/041-s4-authorization-hygiene, contracts/authorization.md). An
 *   HttpException keeps the message the code chose, whatever its status. On a
 *   deployed API any other error with a status of 500 or more gets a generic
 *   message, like an unclassified GraphQL error (BAD-477).
 */
@Catch()
export class ApiExceptionFilter extends SentryGlobalFilter {
  private readonly silenceLogger = new Logger(ApiExceptionFilter.name);
  private readonly errorLogger = new Logger("ExceptionsHandler");
  /**
   * Replace the message of an unexpected error with a generic one; on where
   * real users are served, read like the GraphQL server settings.
   */
  private readonly hideInternalMessages = isDeployedEnvironment(process.env["NODE_ENV"]);

  override catch(exception: unknown, host: ArgumentsHost): void {
    const code = getCode(exception);
    if (code && SILENCED_CODES.has(code)) {
      this.silenceLogger.debug(`Client disconnected (${code}); response aborted`);
      return;
    }

    if (host.getType<string>() === "graphql") {
      if (!(exception instanceof HttpException)) {
        captureException(exception, {
          mechanism: { handled: false, type: "auto.graphql.nestjs.global_filter" },
        });
      }
      throw exception;
    }

    if (host.getType() === "http" && exception instanceof HttpException) {
      const status = exception.getStatus();
      const errorCode = errorCodeForStatus(status);
      if (!errorCode) {
        return super.catch(exception, host);
      }
      const policies = refusedPolicies(exception);
      const body = {
        statusCode: status,
        code: errorCode,
        message: httpExceptionMessage(exception),
        ...(errorCode === ErrorCode.PERMISSION_DENIED && policies?.length ? { policies } : {}),
        ...requestIdField(),
      };
      return super.catch(new HttpException(body, status), host);
    }

    return super.catch(exception, host);
  }

  override handleUnknownError(
    exception: unknown,
    host: ArgumentsHost,
    applicationRef: HttpServer
  ): void {
    const httpError = this.isHttpError(exception) ? exception : undefined;
    const statusCode = httpError ? httpError.statusCode : HttpStatus.INTERNAL_SERVER_ERROR;
    // An object with a statusCode and a message (Fastify, an SDK) is not an
    // outcome our code chose: hide a 5xx one like any unexpected error.
    const showMessage = httpError && (statusCode < 500 || !this.hideInternalMessages);
    const body = {
      statusCode,
      code: errorCodeForStatus(statusCode) ?? ErrorCode.INTERNAL_ERROR,
      message: showMessage ? httpError.message : INTERNAL_SERVER_ERROR_MESSAGE,
      ...requestIdField(),
    };
    const response = host.getArgByIndex(1);

    if (applicationRef.isHeadersSent(response)) {
      applicationRef.end(response);
    } else {
      applicationRef.reply(response, body, statusCode);
    }
    if (body.code === ErrorCode.INTERNAL_ERROR && !(exception instanceof IntrinsicException)) {
      this.errorLogger.error(exception);
    }
  }
}
