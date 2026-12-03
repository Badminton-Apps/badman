/**
 * Runs `tasks` with at most `parallelism` of them at the same time and returns
 * their results in the order of `tasks`.
 *
 * Pass functions, not promises: a promise is already running when it is
 * created, so a list of promises cannot be limited (BAD-416, D1).
 *
 * When a task fails, no new tasks start; the run waits for the tasks still
 * running and then rejects with the first error. That way nothing keeps using
 * a transaction after the caller has seen the error and rolled it back.
 */
export async function runParallel<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  parallelism = 10
): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  const limit = Math.max(1, Math.floor(parallelism));
  let next = 0;
  let failed = false;
  let firstError: unknown;

  const worker = async () => {
    while (!failed && next < tasks.length) {
      const index = next++;
      try {
        results[index] = await tasks[index]();
      } catch (error) {
        if (!failed) {
          failed = true;
          firstError = error;
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));

  if (failed) {
    throw firstError;
  }
  return results;
}
