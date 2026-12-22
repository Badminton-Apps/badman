import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { GraphQLError, GraphQLFormattedError } from "graphql";
import { RequestContext } from "@badman/backend-logging";
import { ErrorCode } from "./error-codes";
import { createFormatError, errorCodeForStatus } from "./format-error";

/** What Apollo hands formatError for an error thrown inside a resolver. */
function resolverError(original: unknown, code = "INTERNAL_SERVER_ERROR") {
  const error = new GraphQLError(original instanceof Error ? original.message : "boom", {
    path: ["someMutation"],
    originalError: original instanceof Error ? original : undefined,
    extensions: { code },
  });
  const formatted: GraphQLFormattedError = {
    message: error.message,
    path: ["someMutation"],
    locations: [{ line: 1, column: 3 }],
    extensions: { code, stacktrace: ["at somewhere"] },
  };
  return { error, formatted };
}

describe("errorCodeForStatus", () => {
  it.each([
    [400, ErrorCode.BAD_USER_INPUT],
    [401, ErrorCode.UNAUTHENTICATED],
    [403, ErrorCode.PERMISSION_DENIED],
    [404, ErrorCode.NOT_FOUND],
    [409, ErrorCode.BAD_USER_INPUT],
    [422, ErrorCode.BAD_USER_INPUT],
    [429, ErrorCode.RATE_LIMITED],
    [500, ErrorCode.INTERNAL_ERROR],
    [503, ErrorCode.INTERNAL_ERROR],
  ])("maps %i to %s", (status, code) => {
    expect(errorCodeForStatus(status)).toBe(code);
  });
});

describe("formatError", () => {
  const logger = { error: jest.fn() };
  const captureException = jest.fn();
  const format = createFormatError({ hideInternalMessages: false, logger, captureException });
  const hiding = createFormatError({ hideInternalMessages: true, logger, captureException });

  afterEach(() => jest.clearAllMocks());

  it("leaves a GraphQLError with a registry code unchanged", () => {
    const thrown = new GraphQLError("Too late", {
      extensions: { code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED, closedAt: "x" },
    });
    const { error, formatted } = resolverError(thrown, ErrorCode.RESULT_EDIT_WINDOW_CLOSED);

    expect(format(formatted, error)).toBe(formatted);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("leaves Apollo's own request errors unchanged", () => {
    const formatted: GraphQLFormattedError = {
      message: "Cannot query field",
      extensions: { code: "GRAPHQL_VALIDATION_FAILED" },
    };

    expect(format(formatted, new GraphQLError("Cannot query field"))).toBe(formatted);
  });

  it.each([
    [new UnauthorizedException("You need to log in for this"), ErrorCode.UNAUTHENTICATED],
    [new NotFoundException("Club not found"), ErrorCode.NOT_FOUND],
    [new BadRequestException("Wrong input"), ErrorCode.BAD_USER_INPUT],
    [new UnprocessableEntityException("Wrong input"), ErrorCode.BAD_USER_INPUT],
    [new ConflictException("Already there"), ErrorCode.BAD_USER_INPUT],
  ])("maps %p to its code and keeps the message", (exception, code) => {
    const { error, formatted } = resolverError(exception, "SOMETHING_NEST_SET");

    expect(format(formatted, error)).toEqual({
      message: exception.message,
      path: ["someMutation"],
      locations: [{ line: 1, column: 3 }],
      extensions: { code },
    });
  });

  it("maps a refused policy to PERMISSION_DENIED and names the policy", () => {
    const exception = new ForbiddenException({
      message: "You do not have permission to do this",
      policies: ["clubClaim(edit:club)", "globalClaim(edit-any:club)"],
    });
    const { error, formatted } = resolverError(exception);

    expect(format(formatted, error)).toEqual({
      message: "You do not have permission to do this",
      path: ["someMutation"],
      locations: [{ line: 1, column: 3 }],
      extensions: {
        code: ErrorCode.PERMISSION_DENIED,
        policies: ["clubClaim(edit:club)", "globalClaim(edit-any:club)"],
      },
    });
  });

  it("uses the validation messages of a BadRequestException", () => {
    const exception = new BadRequestException(["name must be a string", "season must be a number"]);
    const { error, formatted } = resolverError(exception);

    expect(format(formatted, error).message).toBe("name must be a string; season must be a number");
  });

  it("turns a plain Error into INTERNAL_ERROR and logs the original", () => {
    const thrown = new Error("relation does not exist");
    const { error, formatted } = resolverError(thrown);

    expect(format(formatted, error)).toEqual({
      ...formatted,
      extensions: { ...formatted.extensions, code: ErrorCode.INTERNAL_ERROR },
    });
    expect(logger.error).toHaveBeenCalledWith(thrown.message, thrown.stack);
  });

  it("drops what Nest's own transform adds to a 5xx HttpException", () => {
    const thrown = new BadGatewayException("upstream down");
    const { error } = resolverError(thrown);
    // What ApolloBaseDriver's transform hands on for a status it does not know.
    const transformed: GraphQLFormattedError = {
      message: "upstream down",
      path: ["someMutation"],
      extensions: {
        code: "INTERNAL_SERVER_ERROR",
        status: 502,
        originalError: { message: "upstream down", error: "Bad Gateway", statusCode: 502 },
        stacktrace: ["at somewhere"],
      },
    };

    expect(format(transformed, error)).toEqual({
      message: "upstream down",
      path: ["someMutation"],
      extensions: { code: ErrorCode.INTERNAL_ERROR, stacktrace: ["at somewhere"] },
    });
  });

  it("does not give an error code to a non-error status", () => {
    const thrown = new HttpException("Still generating", 202);
    const { error, formatted } = resolverError(thrown);

    expect(format(formatted, error).extensions?.["code"]).toBe(ErrorCode.INTERNAL_ERROR);
    expect(errorCodeForStatus(202)).toBeUndefined();
  });

  it("treats a 5xx HttpException as an internal error", () => {
    const thrown = new InternalServerErrorException("db down");
    const { error, formatted } = resolverError(thrown);

    expect(format(formatted, error).extensions?.["code"]).toBe(ErrorCode.INTERNAL_ERROR);
    expect(logger.error).toHaveBeenCalled();
  });

  it("hides the message and details of an internal error when asked", () => {
    const thrown = new Error("relation does not exist");
    const { error, formatted } = resolverError(thrown);

    expect(hiding(formatted, error)).toEqual({
      message: "Something went wrong",
      path: ["someMutation"],
      locations: [{ line: 1, column: 3 }],
      extensions: { code: ErrorCode.INTERNAL_ERROR },
    });
  });

  it("still shows the message of a classified error when hiding", () => {
    const { error, formatted } = resolverError(new NotFoundException("Club not found"));

    expect(hiding(formatted, error).message).toBe("Club not found");
  });

  it("passes a classified error with its payload unchanged when hiding (BAD-477)", () => {
    const thrown = new GraphQLError("Too late", {
      extensions: { code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED, closedAt: "2026-12-01T10:00:00Z" },
    });
    const error = new GraphQLError("Too late", { path: ["enterResult"], originalError: thrown });
    const formatted: GraphQLFormattedError = {
      message: "Too late",
      path: ["enterResult"],
      extensions: { code: ErrorCode.RESULT_EDIT_WINDOW_CLOSED, closedAt: "2026-12-01T10:00:00Z" },
    };

    expect(hiding(formatted, error)).toBe(formatted);
  });

  it("keeps the message of a deliberate 5xx HttpException when hiding (BAD-477)", () => {
    const { error, formatted } = resolverError(
      new ServiceUnavailableException("CP export is not configured")
    );

    const result = RequestContext.run("req-5xx", () => hiding(formatted, error));

    expect(result).toEqual({
      message: "CP export is not configured",
      path: ["someMutation"],
      locations: [{ line: 1, column: 3 }],
      extensions: { code: ErrorCode.INTERNAL_ERROR, requestId: "req-5xx" },
    });
  });

  describe("an INTERNAL_ERROR a resolver throws itself (BAD-477)", () => {
    const thrown = () =>
      new GraphQLError("Internal error.", { extensions: { code: ErrorCode.INTERNAL_ERROR } });

    it("adds the request id and keeps the message locally", () => {
      const { error, formatted } = resolverError(thrown(), ErrorCode.INTERNAL_ERROR);

      const result = RequestContext.run("req-own", () => format(formatted, error));

      expect(result.message).toBe("Internal error.");
      expect(result.extensions).toEqual({
        code: ErrorCode.INTERNAL_ERROR,
        stacktrace: ["at somewhere"],
        requestId: "req-own",
      });
    });

    it("gets the generic message and the request id when hiding", () => {
      const { error, formatted } = resolverError(thrown(), ErrorCode.INTERNAL_ERROR);

      const result = RequestContext.run("req-own", () => hiding(formatted, error));

      expect(result).toEqual({
        message: "Something went wrong",
        path: ["someMutation"],
        locations: [{ line: 1, column: 3 }],
        extensions: { code: ErrorCode.INTERNAL_ERROR, requestId: "req-own" },
      });
    });

    it("is not logged or sent to Sentry again", () => {
      const { error, formatted } = resolverError(thrown(), ErrorCode.INTERNAL_ERROR);

      hiding(formatted, error);

      expect(logger.error).not.toHaveBeenCalled();
      expect(captureException).not.toHaveBeenCalled();
    });
  });

  describe("request id and Sentry (BAD-473)", () => {
    it("adds the request id to an internal error", () => {
      const { error, formatted } = resolverError(new Error("relation does not exist"));

      const result = RequestContext.run("req-1", () => format(formatted, error));

      expect(result.extensions?.["requestId"]).toBe("req-1");
    });

    it("adds the request id when hiding the message", () => {
      const { error, formatted } = resolverError(new Error("relation does not exist"));

      const result = RequestContext.run("req-2", () => hiding(formatted, error));

      expect(result.extensions).toEqual({ code: ErrorCode.INTERNAL_ERROR, requestId: "req-2" });
    });

    it("leaves the request id out outside a request", () => {
      const { error, formatted } = resolverError(new Error("relation does not exist"));

      expect(format(formatted, error).extensions).not.toHaveProperty("requestId");
    });

    it("sends an unclassified error to Sentry", () => {
      const thrown = new Error("relation does not exist");
      const { error, formatted } = resolverError(thrown);

      format(formatted, error);

      expect(captureException).toHaveBeenCalledWith(thrown);
    });

    it("logs a 5xx HttpException without sending it to Sentry", () => {
      const thrown = new InternalServerErrorException("db down");
      const { error, formatted } = resolverError(thrown);

      format(formatted, error);

      expect(logger.error).toHaveBeenCalled();
      expect(captureException).not.toHaveBeenCalled();
    });

    it("does not send a classified error to Sentry", () => {
      const { error, formatted } = resolverError(new NotFoundException("Club not found"));

      format(formatted, error);

      expect(captureException).not.toHaveBeenCalled();
    });

    it("does not add a request id to a classified error", () => {
      const { error, formatted } = resolverError(new NotFoundException("Club not found"));

      const result = RequestContext.run("req-3", () => format(formatted, error));

      expect(result.extensions).toEqual({ code: ErrorCode.NOT_FOUND });
    });
  });
});
