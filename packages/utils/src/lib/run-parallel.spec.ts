import { runParallel } from "./run-parallel";

/** A task that resolves when the test says so, and records when it started. */
function deferredTask<T>(started: number[], index: number) {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const task = jest.fn(() => {
    started.push(index);
    return promise;
  });
  return { task, resolve, reject };
}

/** Lets pending promise callbacks run. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("runParallel", () => {
  it("returns an empty array for no tasks", async () => {
    await expect(runParallel([])).resolves.toEqual([]);
  });

  it("does not start more tasks than the limit", async () => {
    const started: number[] = [];
    const tasks = Array.from({ length: 5 }, (_, i) => deferredTask<number>(started, i));

    const run = runParallel(
      tasks.map((t) => t.task),
      2
    );
    await flush();
    expect(started).toEqual([0, 1]);

    tasks[1].resolve(1);
    await flush();
    expect(started).toEqual([0, 1, 2]);

    tasks[0].resolve(0);
    tasks[2].resolve(2);
    await flush();
    expect(started).toEqual([0, 1, 2, 3, 4]);

    tasks[3].resolve(3);
    tasks[4].resolve(4);
    await expect(run).resolves.toEqual([0, 1, 2, 3, 4]);
  });

  it("returns the results in the order of the tasks, not of completion", async () => {
    const results = await runParallel(
      [30, 0, 10].map((ms, i) => () => new Promise<number>((r) => setTimeout(() => r(i), ms))),
      3
    );
    expect(results).toEqual([0, 1, 2]);
  });

  it("limits to 10 tasks by default", async () => {
    const started: number[] = [];
    const tasks = Array.from({ length: 12 }, (_, i) => deferredTask<number>(started, i));

    const run = runParallel(tasks.map((t) => t.task));
    await flush();
    expect(started).toHaveLength(10);

    tasks.forEach((t, i) => t.resolve(i));
    await expect(run).resolves.toHaveLength(12);
  });

  it("runs tasks one by one with a limit of 1", async () => {
    const order: string[] = [];
    await runParallel(
      [0, 1, 2].map((i) => async () => {
        order.push(`start ${i}`);
        await flush();
        order.push(`end ${i}`);
      }),
      1
    );
    expect(order).toEqual(["start 0", "end 0", "start 1", "end 1", "start 2", "end 2"]);
  });

  it("treats a NaN limit as 1 instead of running nothing", async () => {
    const order: number[] = [];
    const results = await runParallel(
      [0, 1].map((i) => async () => {
        order.push(i);
        return i;
      }),
      Number.NaN
    );
    expect(results).toEqual([0, 1]);
    expect(order).toEqual([0, 1]);
  });

  it("treats a limit below 1 as 1", async () => {
    const started: number[] = [];
    const tasks = Array.from({ length: 2 }, (_, i) => deferredTask<number>(started, i));

    const run = runParallel(
      tasks.map((t) => t.task),
      0
    );
    await flush();
    expect(started).toEqual([0]);

    tasks[0].resolve(0);
    await flush();
    tasks[1].resolve(1);
    await expect(run).resolves.toEqual([0, 1]);
  });

  it("after a failure, starts no new tasks, waits for the running ones, then rejects with the first error", async () => {
    const started: number[] = [];
    const tasks = Array.from({ length: 4 }, (_, i) => deferredTask<number>(started, i));
    let settled = false;

    const run = runParallel(
      tasks.map((t) => t.task),
      2
    ).finally(() => {
      settled = true;
    });
    run.catch(() => undefined);
    await flush();

    const failure = new Error("first");
    tasks[0].reject(failure);
    await flush();
    // Task 1 is still running: no new task starts and the run has not settled yet.
    expect(started).toEqual([0, 1]);
    expect(settled).toBe(false);

    tasks[1].reject(new Error("second"));
    await expect(run).rejects.toBe(failure);
    expect(tasks[2].task).not.toHaveBeenCalled();
    expect(tasks[3].task).not.toHaveBeenCalled();
  });

  it("rejects when a task throws synchronously", async () => {
    const failure = new Error("sync");
    await expect(
      runParallel([
        () => {
          throw failure;
        },
      ])
    ).rejects.toBe(failure);
  });
});
