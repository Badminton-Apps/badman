// P1: what the Sequelize pool settings do under bursts of requests.
// Simulates the API: bursts of parallel "requests", each running a series of short
// primary-key lookups (like the per-encounter lookups in Encounters), with a quiet
// period between bursts that is longer than the default idle timeout (10 s).
// Usage (from the repo root): node specs/040-s2-slow-queries/measurements/pool.js
// Connection settings come from DB_* env vars; DB_DATABASE defaults to badman_prod_copy.
const { Sequelize, QueryTypes } = require("../../../packages/backend-database/node_modules/sequelize");

const configs = {
  "default (max 5, min 0, idle 10 s)": undefined,
  "proposed (max 15, min 2, idle 60 s)": { max: 15, min: 2, idle: 60_000, acquire: 30_000 },
};
const BURSTS = 3, REQUESTS = 20, QUERIES_PER_REQUEST = 15, QUIET_MS = 12_000;

async function run(label, pool) {
  const sequelize = new Sequelize(process.env.DB_DATABASE || "badman_prod_copy", process.env.DB_USER, process.env.DB_PASSWORD, {
    host: process.env.DB_IP || "localhost", port: Number(process.env.DB_PORT || 5432), dialect: "postgres", logging: false, ...(pool ? { pool } : {}),
  });
  let connects = 0, acquireWaits = [];
  sequelize.addHook("afterConnect", () => { connects++; });
  sequelize.addHook("beforePoolAcquire", (opts) => { opts.__t = performance.now(); });
  sequelize.addHook("afterPoolAcquire", (_c, opts) => { if (opts?.__t) acquireWaits.push(performance.now() - opts.__t); });
  const ids = (await sequelize.query(`SELECT id FROM event."Locations" LIMIT 200`, { type: QueryTypes.SELECT })).map((r) => r.id);
  connects = 0; acquireWaits = [];
  const requestTimes = [];
  for (let b = 0; b < BURSTS; b++) {
    await new Promise((r) => setTimeout(r, QUIET_MS));
    await Promise.all(Array.from({ length: REQUESTS }, async () => {
      const t = performance.now();
      for (let q = 0; q < QUERIES_PER_REQUEST; q++) {
        await sequelize.query(`SELECT * FROM event."Locations" WHERE id = :id`, { replacements: { id: ids[(Math.random() * ids.length) | 0] }, type: QueryTypes.SELECT });
      }
      requestTimes.push(performance.now() - t);
    }));
  }
  await sequelize.close();
  const sorted = (a) => [...a].sort((x, y) => x - y);
  const pct = (a, p) => sorted(a)[Math.min(a.length - 1, Math.floor(a.length * p))];
  console.log(`${label}: new connections ${connects}; request p50 ${pct(requestTimes, 0.5).toFixed(1)} ms, p95 ${pct(requestTimes, 0.95).toFixed(1)} ms; ` +
    `wait for a connection p50 ${pct(acquireWaits, 0.5).toFixed(2)} ms, p95 ${pct(acquireWaits, 0.95).toFixed(2)} ms`);
}

(async () => { for (const [label, pool] of Object.entries(configs)) await run(label, pool); })().catch((e) => { console.error(e); process.exit(1); });
