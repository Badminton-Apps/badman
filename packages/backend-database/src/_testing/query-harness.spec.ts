import { QueryRecorder, classifyQuery, harnessSkipReason } from "./query-harness";

describe("harnessSkipReason", () => {
  const env = (overrides: Record<string, string | undefined>): NodeJS.ProcessEnv => ({
    RUN_X: "1",
    DB_DIALECT: "postgres",
    DB_IP: "localhost",
    DB_DATABASE: "badman",
    X_DB: "badman_s2_clone",
    ...overrides,
  });

  it("runs only when enabled", () => {
    expect(harnessSkipReason("RUN_X", "X_DB", env({ RUN_X: undefined }))).toMatch(/RUN_X=1/);
  });

  it("allows a local throwaway clone", () => {
    expect(harnessSkipReason("RUN_X", "X_DB", env({}))).toBeNull();
  });

  it.each(["badman", "badman_prod_copy", "postgres"])("refuses %s", (database) => {
    expect(harnessSkipReason("RUN_X", "X_DB", env({ X_DB: database }))).toMatch(/refuses/);
  });

  it("refuses the database of .env", () => {
    expect(harnessSkipReason("RUN_X", "X_DB", env({ DB_DATABASE: "mine", X_DB: "mine" }))).toMatch(
      /refuses/
    );
  });

  it("refuses a database that is not local", () => {
    expect(harnessSkipReason("RUN_X", "X_DB", env({ DB_IP: "10.0.0.5" }))).toMatch(/local/);
  });

  it("needs the database variable", () => {
    expect(harnessSkipReason("RUN_X", "X_DB", env({ X_DB: undefined }))).toMatch(/X_DB/);
  });
});

describe("QueryRecorder", () => {
  it("counts queries per phase, by kind, table and connection", () => {
    const recorder = new QueryRecorder();
    recorder.onQuery('Executed (default): SELECT 1 FROM "public"."Players"', 2);
    recorder.current = "phase";
    recorder.onQuery('Executed (abc-123): SELECT * FROM "ranking"."RankingLastPlaces" WHERE x', 3);
    recorder.onQuery(
      'Executed (abc-123): INSERT INTO "ranking"."RankingPlaces" (a) VALUES (1) ON CONFLICT (id) DO UPDATE SET a = 1',
      4
    );
    recorder.onQuery('Executed (abc-123): SAVEPOINT "x";', 1);
    recorder.onQuery('Executed (default): UPDATE "public"."Players" SET a = 1', 1);

    expect(recorder.buckets.has("phase")).toBe(true);
    expect(recorder.buckets.size).toBe(1);
    const bucket = recorder.bucket("phase");
    expect(bucket).toMatchObject({
      queries: 4,
      select: 1,
      insert: 1,
      upsert: 1,
      update: 1,
      other: 1,
      dbMs: 9,
      outsideTxn: 1,
      outsideTxnWrites: 1,
    });
    expect(bucket.selects.get("ranking.RankingLastPlaces")).toBe(1);
    expect(bucket.statements.get("ranking.RankingPlaces")).toEqual({
      insert: 1,
      update: 0,
      delete: 0,
    });
    expect(bucket.others.get("SAVEPOINT")).toBe(1);
  });

  it("counts queries in another transaction as outside once the harness transaction is known", () => {
    const recorder = new QueryRecorder();
    recorder.current = "phase";
    recorder.transactionId = "harness-txn";
    recorder.onQuery('Executed (harness-txn): UPDATE "a"."B" SET x = 1', 1);
    recorder.onQuery('Executed (other-txn): INSERT INTO "a"."B" (x) VALUES (1)', 1);

    expect(recorder.bucket("phase")).toMatchObject({ outsideTxn: 1, outsideTxnWrites: 1 });
  });

  it("classifies findOrCreate's temporary function as an insert", () => {
    expect(classifyQuery("CREATE OR REPLACE FUNCTION pg_temp.testfunc() ...")).toBe("insert");
    expect(classifyQuery("WITH x AS (SELECT 1) SELECT * FROM x")).toBe("select");
  });
});
