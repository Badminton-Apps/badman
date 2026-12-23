import { RequestContext } from "./request-context";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("RequestContext", () => {
  it("has no id outside a request", () => {
    expect(RequestContext.currentRequestId()).toBeUndefined();
  });

  it("keeps the id through awaits and timers inside the request", async () => {
    const seen = await RequestContext.run("req-1", async () => {
      await Promise.resolve();
      const fromTimer = await new Promise<string | undefined>((resolve) =>
        setTimeout(() => resolve(RequestContext.currentRequestId()), 1)
      );
      return [RequestContext.currentRequestId(), fromTimer];
    });
    expect(seen).toEqual(["req-1", "req-1"]);
    expect(RequestContext.currentRequestId()).toBeUndefined();
  });

  it("keeps two concurrent requests apart", async () => {
    const run = (id: string, delay: number) =>
      RequestContext.run(id, async () => {
        await new Promise((resolve) => setTimeout(resolve, delay));
        return RequestContext.currentRequestId();
      });
    await expect(Promise.all([run("a", 5), run("b", 1)])).resolves.toEqual(["a", "b"]);
  });

  describe("resolveRequestId", () => {
    it.each(["abc-123", "0b6c3d1e-6c1f-4a7e-9d3b-2f1e4c5a6b7c", "sync:42", "a.b_c"])(
      "keeps a well-formed incoming id %s",
      (id) => {
        expect(RequestContext.resolveRequestId(id)).toBe(id);
      }
    );

    it("takes the first value of a repeated header", () => {
      expect(RequestContext.resolveRequestId(["first", "second"])).toBe("first");
    });

    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["a line break", "abc\ninjected"],
      ["spaces", "abc def"],
      ["too long", "a".repeat(129)],
      ["not a string", 42],
    ])("generates a UUID when the incoming id is %s", (_what, value) => {
      expect(RequestContext.resolveRequestId(value)).toMatch(UUID);
    });
  });
});
