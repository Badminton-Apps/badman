import { corsOptions, corsOriginCheck, parseCorsOrigins } from "./cors";

const answer = (configured: string | undefined, origin: string | undefined) =>
  new Promise<boolean | undefined>((resolve, reject) =>
    corsOriginCheck(configured)(origin, (error, allow) => (error ? reject(error) : resolve(allow)))
  );

describe("CORS origins (BAD-470)", () => {
  it("reads a comma-separated list, ignoring spaces, case, trailing slashes and blanks", () => {
    expect(parseCorsOrigins(" https://Badman.example/ , ,https://staging.example")).toEqual([
      "https://badman.example",
      "https://staging.example",
    ]);
  });

  it.each([undefined, "", " , "])("allows every origin while CORS_ORIGINS is %p", async (value) => {
    await expect(answer(value, "https://anywhere.example")).resolves.toBe(true);
  });

  it("allows a configured origin", async () => {
    await expect(
      answer("https://badman.example,https://staging.example", "https://staging.example")
    ).resolves.toBe(true);
  });

  it("refuses an origin that is not configured", async () => {
    await expect(answer("https://badman.example", "https://other.example")).resolves.toBe(false);
  });

  it("does not match on a prefix", async () => {
    await expect(
      answer("https://badman.example", "https://badman.example.other.test")
    ).resolves.toBe(false);
  });

  it("compares origins as URLs, so a default port or a capital matches", async () => {
    await expect(answer("https://badman.example", "https://Badman.example:443")).resolves.toBe(
      true
    );
  });

  it("refuses an Origin header that is not a URL", async () => {
    await expect(answer("https://badman.example", "null")).resolves.toBe(false);
  });

  it("skips a configured entry that is not a URL", () => {
    expect(parseCorsOrigins("badman.example,https://staging.example")).toEqual([
      "https://staging.example",
    ]);
  });

  it("answers a request without an Origin header, such as a server or a script", async () => {
    await expect(answer("https://badman.example", undefined)).resolves.toBe(true);
  });
});

describe("CORS options", () => {
  it("lets browsers read the request id (BAD-473) and when to retry after a 429 (BAD-487)", () => {
    expect(corsOptions(undefined).exposedHeaders).toEqual(["x-request-id", "retry-after"]);
  });

  it("keeps the methods, credentials and origin check", () => {
    const options = corsOptions("https://badman.example");
    expect(options.credentials).toBe(true);
    expect(options.methods).toEqual(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
    expect(typeof options.origin).toBe("function");
  });
});
