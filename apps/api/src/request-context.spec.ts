import { RequestContext } from "@badman/backend-logging";
import Fastify from "fastify";
import { registerRequestContext } from "./request-context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function app(tag = jest.fn()) {
  const fastify = Fastify();
  registerRequestContext(fastify, tag);
  fastify.get("/seen", async () => ({ requestId: RequestContext.currentRequestId() }));
  // A body is parsed in a callback of the request stream; the id must survive that.
  fastify.post("/seen", async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return { requestId: RequestContext.currentRequestId() };
  });
  await fastify.ready();
  return fastify;
}

describe("request context (BAD-473)", () => {
  it("gives a request without an id a new UUID, in the handler and the response header", async () => {
    const fastify = await app();
    const response = await fastify.inject({ method: "GET", url: "/seen" });

    const { requestId } = response.json();
    expect(requestId).toMatch(UUID);
    expect(response.headers["x-request-id"]).toBe(requestId);
  });

  it("keeps a well-formed incoming id", async () => {
    const fastify = await app();
    const response = await fastify.inject({
      method: "GET",
      url: "/seen",
      headers: { "x-request-id": "trace-123" },
    });

    expect(response.json().requestId).toBe("trace-123");
    expect(response.headers["x-request-id"]).toBe("trace-123");
  });

  it("replaces a malformed incoming id", async () => {
    const fastify = await app();
    const response = await fastify.inject({
      method: "GET",
      url: "/seen",
      headers: { "x-request-id": "bad id" },
    });

    expect(response.json().requestId).toMatch(UUID);
  });

  it("keeps the id through body parsing over a real connection", async () => {
    const fastify = await app();
    await fastify.listen({ port: 0, host: "127.0.0.1" });
    try {
      const { port } = fastify.server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/seen`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-request-id": "with-body" },
        // Large enough to arrive in several chunks.
        body: JSON.stringify({ query: "x".repeat(200_000) }),
      });

      expect((await response.json()).requestId).toBe("with-body");
    } finally {
      await fastify.close();
    }
  });

  it("keeps concurrent requests apart", async () => {
    const fastify = await app();
    const ids = ["one", "two", "three", "four"];
    const responses = await Promise.all(
      ids.map((id) =>
        fastify.inject({
          method: "POST",
          url: "/seen",
          headers: { "x-request-id": id },
          payload: { id },
        })
      )
    );

    expect(responses.map((r) => r.json().requestId)).toEqual(ids);
  });

  it("tags the request for Sentry", async () => {
    const tag = jest.fn();
    const fastify = await app(tag);
    await fastify.inject({ method: "GET", url: "/seen", headers: { "x-request-id": "tagged" } });

    expect(tag).toHaveBeenCalledWith("tagged");
  });
});
