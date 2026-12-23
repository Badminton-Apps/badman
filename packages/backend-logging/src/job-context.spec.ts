import { jobRequestId } from "./job-context";

describe("jobRequestId", () => {
  it("names a job after its queue and id", () => {
    expect(jobRequestId({ id: 42, queue: { name: "sync" } })).toBe("sync:42");
  });

  it("does not take an id from the job data", () => {
    expect(jobRequestId({ id: 42, data: { requestId: "req-7" }, queue: { name: "sync" } })).toBe(
      "sync:42"
    );
  });

  it("falls back when the queue or id is unknown", () => {
    expect(jobRequestId({})).toBe("job:unknown");
  });
});
