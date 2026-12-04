import { QueryTypes, Transaction } from "sequelize";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import * as sequelizeModels from "../models";
import { loadRootEnv } from "./root-env";

/**
 * Building blocks for the query-count harnesses of the slow-query work
 * (spec 040, BAD-417): they run real worker code on a throwaway clone of the
 * production copy, inside one transaction that is always rolled back, and
 * count the queries per phase.
 *
 * Integration tests only. `harnessSkipReason` refuses the main database names,
 * the database of `.env` and non-local hosts. It cannot tell a local server
 * from a tunnel to a remote one: never run a harness through a tunnel.
 */

const PROTECTED_DATABASES = [
  "badman",
  "badman_prod_copy",
  "badman_dump",
  "postgres",
  "template0",
  "template1",
];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"];

/**
 * Why the harness must not run, or null when it may. Loads the repo root
 * `.env` when the harness is enabled (`enabledVar=1`).
 */
export function harnessSkipReason(
  enabledVar: string,
  databaseVar: string,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (env[enabledVar] !== "1") {
    return `set ${enabledVar}=1 to run it`;
  }
  loadRootEnv(env);
  if (env["DB_DIALECT"] !== "postgres") {
    return "it needs DB_DIALECT=postgres";
  }
  const database = env[databaseVar];
  if (!database) {
    return `set ${databaseVar} to a throwaway clone of the production copy`;
  }
  if (PROTECTED_DATABASES.includes(database) || database === env["DB_DATABASE"]) {
    return `it refuses to run against ${database}; use a throwaway clone`;
  }
  if (!LOCAL_HOSTS.includes(env["DB_IP"] ?? "")) {
    return "it only runs against a local database";
  }
  return null;
}

/** Connects to the harness database with every model, recording each query. */
export function connectHarnessDb(
  databaseVar: string,
  recorder: QueryRecorder,
  env: NodeJS.ProcessEnv = process.env
): Sequelize {
  const models = Object.values(sequelizeModels).filter(
    (m): m is ModelCtor => typeof m === "function" && m.prototype instanceof Model
  );
  return new Sequelize({
    dialect: "postgres",
    host: env["DB_IP"],
    port: Number(env["DB_PORT"] ?? 5432),
    username: env["DB_USER"],
    password: env["DB_PASSWORD"],
    database: env[databaseVar],
    models,
    benchmark: true,
    logging: recorder.onQuery,
    // A query outside the transaction that waits on the transaction's locks
    // would hang forever; fail it instead.
    dialectOptions: { lock_timeout: 60_000, statement_timeout: 15 * 60_000 },
  });
}

export type QueryKind = "select" | "insert" | "update" | "delete" | "other";
export type RowCounts = { ins: number; upd: number; del: number };
export type StatementCounts = { insert: number; update: number; delete: number };

export interface QueryBucket {
  /** Wall time, filled in by the harness. */
  ms: number;
  /** Per-query times added up (Sequelize benchmark). */
  dbMs: number;
  queries: number;
  select: number;
  insert: number;
  /** Inserts with ON CONFLICT, also counted in `insert`. */
  upsert: number;
  update: number;
  delete: number;
  other: number;
  /**
   * Queries outside the harness transaction: on the default connection (no
   * transaction), or, once `transactionId` is set, in any other transaction.
   */
  outsideTxn: number;
  outsideTxnWrites: number;
  /** Write statements per table. */
  statements: Map<string, StatementCounts>;
  /** SELECTs per table (the first table in FROM). */
  selects: Map<string, number>;
  /** Other statements by their first word (SAVEPOINT, START, ...). */
  others: Map<string, number>;
  /** Rows written per table, filled in by the harness (`transactionRowStats`). */
  rows: Map<string, RowCounts>;
}

export function classifyQuery(sql: string): QueryKind {
  const head = sql.slice(0, 12).toUpperCase();
  if (head.startsWith("SELECT") || head.startsWith("WITH") || head.startsWith("SHOW")) {
    return "select";
  }
  // findOrCreate wraps its INSERT in a temporary function.
  if (head.startsWith("INSERT") || /^CREATE OR REPLACE FUNCTION pg_temp\./i.test(sql)) {
    return "insert";
  }
  if (head.startsWith("UPDATE")) {
    return "update";
  }
  if (head.startsWith("DELETE")) {
    return "delete";
  }
  return "other";
}

const TABLE = String.raw`((?:"[^"]+"|\w+)(?:\.(?:"[^"]+"|\w+))?)`;

function writeTable(sql: string): string {
  const match =
    new RegExp(String.raw`^(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+${TABLE}`, "i").exec(sql) ??
    new RegExp(String.raw`\bINSERT\s+INTO\s+${TABLE}`, "i").exec(sql);
  return match ? match[1].replace(/"/g, "") : "?";
}

function selectTable(sql: string): string {
  const match = new RegExp(String.raw`\bFROM\s+${TABLE}`, "i").exec(sql);
  return match ? match[1].replace(/"/g, "") : "?";
}

/**
 * Sequelize `logging` callback that counts queries per bucket. Set `current`
 * to the phase that runs; `null` records nothing (the harness's own queries).
 */
export class QueryRecorder {
  current: string | null = null;
  /** The id of the harness transaction; queries in any other transaction count as outside. */
  transactionId: string | null = null;
  readonly buckets = new Map<string, QueryBucket>();

  bucket(name: string): QueryBucket {
    let bucket = this.buckets.get(name);
    if (!bucket) {
      bucket = {
        ms: 0,
        dbMs: 0,
        queries: 0,
        select: 0,
        insert: 0,
        upsert: 0,
        update: 0,
        delete: 0,
        other: 0,
        outsideTxn: 0,
        outsideTxnWrites: 0,
        statements: new Map(),
        selects: new Map(),
        others: new Map(),
        rows: new Map(),
      };
      this.buckets.set(name, bucket);
    }
    return bucket;
  }

  /** With `benchmark: true` Sequelize passes the time in ms. */
  readonly onQuery = (message: string, timing?: unknown): void => {
    if (this.current === null) {
      return;
    }
    const match = /^Execut(?:ing|ed) \(([^)]*)\): ([\s\S]*)$/.exec(message);
    if (!match) {
      return;
    }
    const [, connection, rawSql] = match;
    const sql = rawSql.trimStart();
    const kind = classifyQuery(sql);
    const bucket = this.bucket(this.current);
    bucket.queries++;
    bucket[kind]++;
    if (typeof timing === "number") {
      bucket.dbMs += timing;
    }
    const isWrite = kind === "insert" || kind === "update" || kind === "delete";
    if (kind === "insert" && /\bON CONFLICT\b/i.test(sql)) {
      bucket.upsert++;
    }
    // Transaction queries run on a connection named after the transaction id
    // (savepoints share their parent's id).
    if (
      connection === "default" ||
      (this.transactionId !== null && connection !== this.transactionId)
    ) {
      bucket.outsideTxn++;
      if (isWrite) {
        bucket.outsideTxnWrites++;
      }
    }
    if (kind === "other") {
      const word = (/^\w+/.exec(sql)?.[0] ?? "?").toUpperCase();
      bucket.others.set(word, (bucket.others.get(word) ?? 0) + 1);
    }
    if (kind === "select") {
      const table = selectTable(sql);
      bucket.selects.set(table, (bucket.selects.get(table) ?? 0) + 1);
    }
    if (isWrite) {
      const table = writeTable(sql);
      const counts = bucket.statements.get(table) ?? { insert: 0, update: 0, delete: 0 };
      counts[kind]++;
      bucket.statements.set(table, counts);
    }
  };
}

/** Rows inserted, updated and deleted so far in this transaction, per table. */
export async function transactionRowStats(
  sequelize: Sequelize,
  transaction: Transaction
): Promise<Map<string, RowCounts>> {
  const rows = await sequelize.query<{
    schemaname: string;
    relname: string;
    n_tup_ins: string;
    n_tup_upd: string;
    n_tup_del: string;
  }>(
    `SELECT schemaname, relname, n_tup_ins, n_tup_upd, n_tup_del
       FROM pg_stat_xact_user_tables
      WHERE n_tup_ins + n_tup_upd + n_tup_del > 0`,
    { type: QueryTypes.SELECT, transaction }
  );
  return new Map(
    rows.map((r) => [
      `${r.schemaname}.${r.relname}`,
      { ins: Number(r.n_tup_ins), upd: Number(r.n_tup_upd), del: Number(r.n_tup_del) },
    ])
  );
}

export function diffRows(
  after: Map<string, RowCounts>,
  before: Map<string, RowCounts>
): Map<string, RowCounts> {
  const diff = new Map<string, RowCounts>();
  for (const [table, counts] of after) {
    const prev = before.get(table) ?? { ins: 0, upd: 0, del: 0 };
    const delta = {
      ins: counts.ins - prev.ins,
      upd: counts.upd - prev.upd,
      del: counts.del - prev.del,
    };
    if (delta.ins || delta.upd || delta.del) {
      diff.set(table, delta);
    }
  }
  return diff;
}

/** Aggregate counts only, as JSON-friendly objects. */
export function bucketReport(name: string, bucket: QueryBucket) {
  return {
    phase: name,
    ms: Math.round(bucket.ms),
    dbMs: Math.round(bucket.dbMs),
    queries: bucket.queries,
    select: bucket.select,
    insert: bucket.insert,
    upsert: bucket.upsert,
    update: bucket.update,
    delete: bucket.delete,
    other: bucket.other,
    outsideTxn: bucket.outsideTxn,
    outsideTxnWrites: bucket.outsideTxnWrites,
    statements: Object.fromEntries(bucket.statements),
    selects: Object.fromEntries([...bucket.selects].sort((a, b) => b[1] - a[1])),
    others: Object.fromEntries(bucket.others),
    rows: Object.fromEntries(bucket.rows),
  };
}
export type BucketReport = ReturnType<typeof bucketReport>;

/** A plain-text table of the phases, then rows, statements and top SELECTs per phase. */
export function formatBucketReports(reports: BucketReport[]): string {
  const lines: string[] = [];
  const widths = [24, 9, 9, 9, 8, 8, 9, 8, 8, 7];
  const row = (cells: (string | number)[]) =>
    cells.map((c, i) => (i === 0 ? `${c}`.padEnd(widths[i]) : `${c}`.padStart(widths[i]))).join("");
  lines.push(
    row([
      "phase",
      "wall ms",
      "sum q ms",
      "queries",
      "SELECT",
      "INSERT",
      "(upsert)",
      "UPDATE",
      "DELETE",
      "no-txn",
    ])
  );
  const total = { ms: 0, dbMs: 0, queries: 0, select: 0, insert: 0, upsert: 0, update: 0 };
  let deletes = 0;
  let outside = 0;
  for (const r of reports) {
    lines.push(
      row([
        r.phase,
        r.ms,
        r.dbMs,
        r.queries,
        r.select,
        r.insert,
        r.upsert,
        r.update,
        r.delete,
        r.outsideTxn,
      ])
    );
    total.ms += r.ms;
    total.dbMs += r.dbMs;
    total.queries += r.queries;
    total.select += r.select;
    total.insert += r.insert;
    total.upsert += r.upsert;
    total.update += r.update;
    deletes += r.delete;
    outside += r.outsideTxn;
  }
  lines.push(
    row([
      "TOTAL",
      total.ms,
      total.dbMs,
      total.queries,
      total.select,
      total.insert,
      total.upsert,
      total.update,
      deletes,
      outside,
    ])
  );

  const pad = (v: string | number, w: number) => `${v}`.padStart(w);
  lines.push("", "Rows written per phase and table (+inserted ~updated -deleted)");
  for (const r of reports) {
    for (const [table, c] of Object.entries(r.rows)) {
      lines.push(
        `  ${r.phase.padEnd(24)}${table.padEnd(40)}${pad(`+${c.ins}`, 9)}${pad(`~${c.upd}`, 9)}${pad(`-${c.del}`, 9)}`
      );
    }
  }
  lines.push("", "Write statements per phase and table (INSERT / UPDATE / DELETE)");
  for (const r of reports) {
    for (const [table, c] of Object.entries(r.statements)) {
      lines.push(
        `  ${r.phase.padEnd(24)}${table.padEnd(40)}${pad(c.insert, 9)}${pad(c.update, 9)}${pad(c.delete, 9)}`
      );
    }
  }
  lines.push("", "Other statements per phase (first word)");
  for (const r of reports) {
    for (const [word, count] of Object.entries(r.others)) {
      lines.push(`  ${r.phase.padEnd(24)}${word.padEnd(40)}${pad(count, 9)}`);
    }
  }
  lines.push("", "SELECTs per phase and table (top 6)");
  for (const r of reports) {
    for (const [table, count] of Object.entries(r.selects).slice(0, 6)) {
      lines.push(`  ${r.phase.padEnd(24)}${table.padEnd(40)}${pad(count, 9)}`);
    }
  }
  return lines.join("\n");
}
