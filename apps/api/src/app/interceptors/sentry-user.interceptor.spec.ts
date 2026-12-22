import { CallHandler, ExecutionContext } from "@nestjs/common";
import { of } from "rxjs";
import { SentryUserInterceptor } from "./sentry-user.interceptor";

function httpContext(request: unknown): ExecutionContext {
  return {
    getType: () => "http",
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** What Nest hands an interceptor for a GraphQL operation: root, args, context, info. */
function graphqlContext(request: unknown): ExecutionContext {
  const args = [{}, {}, { req: request }, {}];
  return {
    getType: () => "graphql",
    getArgs: () => args,
    getArgByIndex: (index: number) => args[index],
    getClass: () => Object,
    getHandler: () => () => undefined,
  } as unknown as ExecutionContext;
}

const next: CallHandler = { handle: () => of("result") };

describe("SentryUserInterceptor (BAD-473)", () => {
  it("gives Sentry only the player id", () => {
    const setUser = jest.fn();
    const interceptor = Object.assign(new SentryUserInterceptor(), { setUser });

    interceptor.intercept(
      httpContext({ user: { id: "player-1", email: "someone@example.com", firstName: "Some" } }),
      next
    );

    expect(setUser).toHaveBeenCalledWith({ id: "player-1" });
  });

  it("reads the player from the GraphQL context", () => {
    const setUser = jest.fn();
    Object.assign(new SentryUserInterceptor(), { setUser }).intercept(
      graphqlContext({ user: { id: "player-2", email: "someone@example.com" } }),
      next
    );

    expect(setUser).toHaveBeenCalledWith({ id: "player-2" });
  });

  it("sets no user for an anonymous request", () => {
    const setUser = jest.fn();
    Object.assign(new SentryUserInterceptor(), { setUser }).intercept(httpContext({}), next);

    expect(setUser).not.toHaveBeenCalled();
  });

  it("passes the handler's result through", (done) => {
    Object.assign(new SentryUserInterceptor(), { setUser: jest.fn() })
      .intercept(httpContext({}), next)
      .subscribe((value) => {
        expect(value).toBe("result");
        done();
      });
  });
});
