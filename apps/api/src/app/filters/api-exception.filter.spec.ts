import {
  ArgumentsHost,
  ForbiddenException,
  HttpException,
  IntrinsicException,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { RequestContext } from "@badman/backend-logging";
import { captureException } from "@sentry/nestjs";
import { ApiExceptionFilter } from "./api-exception.filter";

jest.mock("@sentry/nestjs", () => ({
  ...jest.requireActual("@sentry/nestjs"),
  captureException: jest.fn(),
}));

function setup(type: "http" | "graphql" = "http") {
  const response = {};
  const applicationRef = { reply: jest.fn(), end: jest.fn(), isHeadersSent: jest.fn(() => false) };
  const host = {
    getType: () => type,
    getArgByIndex: (index: number) => (index === 1 ? response : undefined),
  } as unknown as ArgumentsHost;
  const filter = new ApiExceptionFilter(applicationRef as never);
  return { filter, host, response, applicationRef };
}

describe("ApiExceptionFilter", () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  it.each([
    [new UnauthorizedException("You need to log in for this"), 401, "UNAUTHENTICATED"],
    [new NotFoundException("Team not found"), 404, "NOT_FOUND"],
  ])("replies to %p with its status and registry code", (exception, status, code) => {
    const { filter, host, response, applicationRef } = setup();

    filter.catch(exception, host);

    expect(applicationRef.reply).toHaveBeenCalledWith(
      response,
      { statusCode: status, code, message: exception.message },
      status
    );
  });

  it("replies PERMISSION_DENIED to a refused policy, naming the policies like GraphQL", () => {
    const { filter, host, response, applicationRef } = setup();

    filter.catch(
      new ForbiddenException({
        message: "You do not have permission to do this",
        policies: ["globalClaim(x)"],
      }),
      host
    );

    expect(applicationRef.reply).toHaveBeenCalledWith(
      response,
      {
        statusCode: 403,
        code: "PERMISSION_DENIED",
        message: "You do not have permission to do this",
        policies: ["globalClaim(x)"],
      },
      403
    );
  });

  it("replies INTERNAL_ERROR with a generic message to anything else", () => {
    const { filter, host, response, applicationRef } = setup();

    filter.catch(new Error("relation does not exist"), host);

    expect(applicationRef.reply).toHaveBeenCalledWith(
      response,
      { statusCode: 500, code: "INTERNAL_ERROR", message: "Internal server error" },
      500
    );
    expect(Logger.prototype.error).toHaveBeenCalled();
  });

  describe("messages on a deployed API (BAD-477)", () => {
    const previousEnv = process.env["NODE_ENV"];
    afterEach(() => {
      process.env["NODE_ENV"] = previousEnv;
    });

    function deployed(env = "production") {
      process.env["NODE_ENV"] = env;
      return setup();
    }

    it("keeps the message of a deliberate 5xx HttpException", () => {
      const { filter, host, response, applicationRef } = deployed();

      filter.catch(new HttpException("CP export is not configured", 503), host);

      expect(applicationRef.reply).toHaveBeenCalledWith(
        response,
        { statusCode: 503, code: "INTERNAL_ERROR", message: "CP export is not configured" },
        503
      );
    });

    it("keeps the message of a 4xx HttpException", () => {
      const { filter, host, response, applicationRef } = deployed();

      filter.catch(new NotFoundException("Team not found"), host);

      expect(applicationRef.reply).toHaveBeenCalledWith(
        response,
        { statusCode: 404, code: "NOT_FOUND", message: "Team not found" },
        404
      );
    });

    it.each([["production"], ["staging"]])(
      "replaces the message of an error with a 5xx statusCode in %s",
      (env) => {
        const { filter, host, response, applicationRef } = deployed(env);

        filter.catch(Object.assign(new Error("db password=secret"), { statusCode: 502 }), host);

        expect(applicationRef.reply).toHaveBeenCalledWith(
          response,
          { statusCode: 502, code: "INTERNAL_ERROR", message: "Internal server error" },
          502
        );
      }
    );

    it("keeps the message of an error with a 5xx statusCode on a local API", () => {
      const { filter, host, response, applicationRef } = deployed("development");

      filter.catch(Object.assign(new Error("upstream refused"), { statusCode: 502 }), host);

      expect(applicationRef.reply).toHaveBeenCalledWith(
        response,
        { statusCode: 502, code: "INTERNAL_ERROR", message: "upstream refused" },
        502
      );
    });

    it("keeps the message of an error with a 4xx statusCode", () => {
      const { filter, host, response, applicationRef } = deployed();

      filter.catch(Object.assign(new Error("Body is too large"), { statusCode: 413 }), host);

      expect(applicationRef.reply).toHaveBeenCalledWith(
        response,
        { statusCode: 413, code: "BAD_USER_INPUT", message: "Body is too large" },
        413
      );
    });
  });

  it("passes a non-error status through unchanged", () => {
    const { filter, host, response, applicationRef } = setup();

    filter.catch(new HttpException("Still generating", 202), host);

    expect(applicationRef.reply).toHaveBeenCalledWith(
      response,
      { statusCode: 202, message: "Still generating" },
      202
    );
  });

  it("does not log an IntrinsicException", () => {
    const { filter, host, applicationRef } = setup();

    filter.catch(new IntrinsicException("expected"), host);

    expect(applicationRef.reply).toHaveBeenCalled();
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  it("stays silent when the client disconnected", () => {
    const { filter, host, applicationRef } = setup();

    filter.catch(Object.assign(new Error("closed"), { code: "ERR_STREAM_PREMATURE_CLOSE" }), host);

    expect(applicationRef.reply).not.toHaveBeenCalled();
  });

  it("leaves GraphQL errors to the GraphQL formatter", () => {
    const { filter, host, applicationRef } = setup("graphql");
    const exception = new ForbiddenException();

    expect(() => filter.catch(exception, host)).toThrow(exception);
    expect(applicationRef.reply).not.toHaveBeenCalled();
  });

  it("reports unexpected GraphQL errors to Sentry without logging them (formatError logs)", () => {
    const { filter, host } = setup("graphql");
    const exception = new Error("relation does not exist");

    expect(() => filter.catch(exception, host)).toThrow(exception);
    expect(captureException).toHaveBeenCalledWith(exception, expect.anything());
    expect(Logger.prototype.error).not.toHaveBeenCalled();
  });

  describe("request id (BAD-473)", () => {
    it("adds the request id to a classified error", () => {
      const { filter, host, response, applicationRef } = setup();

      RequestContext.run("req-1", () =>
        filter.catch(new NotFoundException("Team not found"), host)
      );

      expect(applicationRef.reply).toHaveBeenCalledWith(
        response,
        { statusCode: 404, code: "NOT_FOUND", message: "Team not found", requestId: "req-1" },
        404
      );
    });

    it("adds the request id to an internal error", () => {
      const { filter, host, response, applicationRef } = setup();

      RequestContext.run("req-2", () => filter.catch(new Error("relation does not exist"), host));

      expect(applicationRef.reply).toHaveBeenCalledWith(
        response,
        {
          statusCode: 500,
          code: "INTERNAL_ERROR",
          message: "Internal server error",
          requestId: "req-2",
        },
        500
      );
    });
  });
});
