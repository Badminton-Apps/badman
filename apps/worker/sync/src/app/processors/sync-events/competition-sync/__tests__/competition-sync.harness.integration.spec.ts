import * as databaseExports from "@badman/backend-database";
import { EncounterGamesGenerationService } from "@badman/backend-encounter-games";
import { PointsService } from "@badman/backend-ranking";
import {
  VisualService,
  XmlClub,
  XmlDrawTypeID,
  XmlGenderID,
  XmlMatch,
  XmlMatchTypeID,
  XmlPlayer,
  XmlScoreStatus,
  XmlSet,
  XmlTeam,
  XmlTeamMatch,
  XmlTournament,
  XmlTournamentDraw,
  XmlTournamentEvent,
} from "@badman/backend-visual";
import { DrawType, GameStatus, GameType, SubEventTypeEnum } from "@badman/utils";
import { ConsoleLogger, Logger } from "@nestjs/common";
import { formatInTimeZone } from "date-fns-tz";
import * as dotenv from "dotenv";
import { existsSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { performance } from "perf_hooks";
import { QueryTypes, Transaction } from "sequelize";
import { Model, ModelCtor, Sequelize } from "sequelize-typescript";
import { WINNER_VALUE_MAPPING } from "../../../../utils/mapWinnerValues";
import { CompetitionSyncer } from "../competition-sync";
import { prefetchCompetitionVisual } from "../visual-prefetch";

/**
 * Measurement harness for one competition event sync (BAD-416, S2 group D).
 *
 * Counts the queries of `CompetitionSyncer.process` per step, so every change
 * to the sync worker (D1–D6 in specs/040-s2-slow-queries/research.md) has a
 * before and after. It does not assert behaviour; it prints a report.
 *
 * How it works:
 * - Connects to a throwaway clone of the production copy (SYNC_HARNESS_DB),
 *   never to the dev or production database.
 * - Picks one competition event (SYNC_HARNESS_EVENT: id, visual code or exact
 *   name; default: the smallest event of SYNC_HARNESS_SEASON, default 2025,
 *   with at least 300 encounters).
 * - Builds Visual responses from the event's own rows, outside the
 *   transaction, so the sync sees "nothing changed in Visual". Writes in the
 *   event, subevent, draw, entry and encounter steps (apart from the event's
 *   lastSync) mean the fake does not match the database (fidelity check);
 *   writes in the game, point and standing steps are the baseline that D2 and
 *   D3 are about.
 * - Fails when the sync stops early, writes outside the transaction, the
 *   fidelity check finds writes, or the prefetch misses a call other than
 *   getTeam.
 * - Runs the sync in one transaction and always rolls it back.
 *
 * The guard refuses the main database names and non-local hosts. It cannot
 * tell a local server from a tunnel to a remote one: never run it through a
 * tunnel or port-forward.
 *
 * Nothing leaves the machine: Visual is faked (any method the competition
 * sync does not use throws), the points queue throws when touched, and the
 * game generation service only talks to the database. The fixture lives in
 * memory only, and the report holds aggregate counts, no personal data.
 *
 * Run (from apps/worker/sync, dependencies built once with
 * `pnpm turbo run build --filter=worker-sync^...`):
 *   docker exec badman-next-postgres-1 createdb -U badman -T badman_prod_copy badman_s2_sync
 *   RUN_SYNC_HARNESS=1 SYNC_HARNESS_DB=badman_s2_sync pnpm exec jest competition-sync.harness
 *   docker exec badman-next-postgres-1 dropdb -U badman badman_s2_sync
 * Optional: SYNC_HARNESS_JSON=<file> writes the report as JSON for comparisons.
 * Optional: SYNC_HARNESS_PREFETCH=0 syncs without fetching from Visual before
 * the transaction (as before D6), and SYNC_HARNESS_VISUAL_LATENCY_MS=<ms>
 * makes every fake Visual call take that long, to see how long the
 * transaction stays open while waiting on Visual.
 */

const HARNESS = "__harness";
const STEP_ORDER = [
  "event",
  "subevent",
  "ranking",
  "draw",
  "entry",
  "encounter",
  "encounter_location",
  "player",
  "game",
  "point",
  "standing",
  "cleanup",
];
/** Steps whose inserts mean the fake Visual data does not match the database. */
const FIDELITY_STEPS = ["event", "subevent", "draw", "entry", "encounter"];
const PROTECTED_DATABASES = [
  "badman",
  "badman_prod_copy",
  "badman_dump",
  "postgres",
  "template0",
  "template1",
];
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "::1"];
const VISUAL_TIME_FORMAT = "yyyy-MM-dd'T'HH:mm:ss";

// #region environment

function findRepoRoot(start: string): string | undefined {
  let dir = start;
  while (!existsSync(join(dir, "pnpm-workspace.yaml"))) {
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
  return dir;
}

const enabled = process.env["RUN_SYNC_HARNESS"] === "1";
if (enabled) {
  const root = findRepoRoot(__dirname);
  if (root) {
    dotenv.config({ path: join(root, ".env") });
  }
}

function skipReason(): string | null {
  if (!enabled) {
    return "set RUN_SYNC_HARNESS=1 to run it";
  }
  if (process.env["DB_DIALECT"] !== "postgres") {
    return "it needs DB_DIALECT=postgres";
  }
  const database = process.env["SYNC_HARNESS_DB"];
  if (!database) {
    return "set SYNC_HARNESS_DB to a throwaway clone of the production copy";
  }
  if (PROTECTED_DATABASES.includes(database) || database === process.env["DB_DATABASE"]) {
    return `it refuses to run against ${database}; use a throwaway clone`;
  }
  if (!LOCAL_HOSTS.includes(process.env["DB_IP"] ?? "")) {
    return "it only runs against a local database";
  }
  return null;
}

const reason = skipReason();
if (enabled && reason) {
  console.warn(`Competition sync harness skipped: ${reason}.`);
}
const describeOrSkip = reason ? describe.skip : describe;

// #endregion

// #region query recorder

type QueryKind = "select" | "insert" | "update" | "delete" | "other";
type RowCounts = { ins: number; upd: number; del: number };
type StatementCounts = { insert: number; update: number; delete: number };

interface Bucket {
  ms: number;
  dbMs: number;
  queries: number;
  select: number;
  insert: number;
  upsert: number;
  update: number;
  delete: number;
  other: number;
  outsideTxn: number;
  outsideTxnWrites: number;
  statements: Map<string, StatementCounts>;
  selects: Map<string, number>;
  rows: Map<string, RowCounts>;
  logs: Map<string, number>;
}

function classify(sql: string): QueryKind {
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

/** The first table a SELECT reads from. */
function selectTable(sql: string): string {
  const match = new RegExp(String.raw`\bFROM\s+${TABLE}`, "i").exec(sql);
  return match ? match[1].replace(/"/g, "") : "?";
}

class Recorder {
  current = "setup";
  readonly buckets = new Map<string, Bucket>();

  bucket(name = this.current): Bucket {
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
        rows: new Map(),
        logs: new Map(),
      };
      this.buckets.set(name, bucket);
    }
    return bucket;
  }

  /** Sequelize `logging` callback; with `benchmark: true` it gets the time in ms. */
  readonly onQuery = (message: string, timing?: unknown): void => {
    if (this.current === HARNESS) {
      return;
    }
    const match = /^Execut(?:ing|ed) \(([^)]*)\): ([\s\S]*)$/.exec(message);
    if (!match) {
      return;
    }
    const [, connection, rawSql] = match;
    const sql = rawSql.trimStart();
    const kind = classify(sql);
    const bucket = this.bucket();
    bucket.queries++;
    bucket[kind]++;
    if (typeof timing === "number") {
      bucket.dbMs += timing;
    }
    const isWrite = kind === "insert" || kind === "update" || kind === "delete";
    if (kind === "insert" && /\bON CONFLICT\b/i.test(sql)) {
      bucket.upsert++;
    }
    // Transaction queries run on a connection named after the transaction id.
    if (connection === "default") {
      bucket.outsideTxn++;
      if (isWrite) {
        bucket.outsideTxnWrites++;
      }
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

  count(category: string): void {
    const bucket = this.bucket(this.current === HARNESS ? "setup" : this.current);
    bucket.logs.set(category, (bucket.logs.get(category) ?? 0) + 1);
  }
}

/** Rows inserted, updated and deleted so far in this transaction, per table. */
async function transactionRowStats(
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

function diffRows(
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

// #endregion

// #region log capture

/** Known sync log messages, counted per step. Messages themselves are never printed. */
const LOG_CATEGORIES: [RegExp, string][] = [
  [/^team entry not found/, "entry created (team had no entry in the sub-event)"],
  [/^Team existed multiple season/, "entry removed (team of another season)"],
  [/^Entry existed but was removed/, "entry removed (not in the Visual draw)"],
  [/^Team .* not found$/, "team not found"],
  [/^Club not found/, "club not found"],
  [/^Could not determine unique team/, "team not unique"],
  [/^Having multiple\? Removing old/, "duplicate visual code removed"],
  [/^Event .* not found, might checking it/, "sub-event created"],
  [/no DB match found — creating new encounter/, "encounter created"],
  [/^Enocunter existed but was removed/, "encounter removed (not in Visual)"],
  [/^Skipping destroy for/, "encounter destroy skipped (locally scored games)"],
  [/^generateGames failed/, "generateGames failed"],
  [/^Skipping generateGames/, "generateGames skipped (no home team)"],
  [/already has \d+ games — skipping Visual match/, "Visual match skipped (8 games already)"],
  [/^No locations found for club/, "no location for the home club"],
  [/^Multiple locations found/, "several locations match"],
  [/^No entries found/, "entry created in the standing step"],
  [/^Error on bulk create game player membership/, "game player insert failed"],
  [/^Step .*failed/, "step failed"],
  [/^Updating encounter score/, "encounter score rewritten (Game hook, D5)"],
];

function categorize(message: unknown): string | undefined {
  const text = typeof message === "string" ? message : "";
  return LOG_CATEGORIES.find(([pattern]) => pattern.test(text))?.[1];
}

function installLogCapture(recorder: Recorder): { restore: () => void } {
  const record =
    (level: string) =>
    (message: unknown): void => {
      const category = categorize(message);
      if (category) {
        recorder.count(category);
      } else if (level === "warn" || level === "error" || level === "fatal") {
        recorder.count(`other ${level} messages`);
      }
    };
  Logger.overrideLogger({
    log: record("log"),
    warn: record("warn"),
    error: record("error"),
    fatal: record("fatal"),
    debug: () => undefined,
    verbose: () => undefined,
  });
  // Game.updateEncounterScore logs with console.log.
  const consoleLog = jest.spyOn(console, "log").mockImplementation((message?: unknown) => {
    recorder.count(categorize(message) ?? "other console.log messages");
  });
  return {
    restore: () => {
      consoleLog.mockRestore();
      Logger.overrideLogger(new ConsoleLogger());
    },
  };
}

// #endregion

// #region fixture: database rows of the event

interface EventRow {
  id: string;
  name: string;
  visualCode: string;
  season: number;
}
interface SubEventRow {
  id: string;
  name: string;
  visualCode: string | null;
  eventType: string | null;
  level: number | null;
}
interface DrawRow {
  id: string;
  name: string;
  visualCode: string | null;
  size: number | null;
  type: string | null;
  subeventId: string;
}
interface EncounterRow {
  id: string;
  drawId: string;
  visualCode: string | null;
  date: Date | null;
  homeTeamId: string | null;
  awayTeamId: string | null;
  homeScore: number | null;
  awayScore: number | null;
  finished: boolean | null;
}
interface TeamRow {
  id: string;
  name: string | null;
  clubId: string | null;
}
interface ClubRow {
  id: string;
  name: string | null;
  clubId: number | null;
  state: string | null;
}
interface GameRow {
  id: string;
  linkId: string;
  visualCode: string | null;
  order: number | null;
  gameType: string | null;
  winner: number | null;
  status: string | null;
  set1Team1: number | null;
  set1Team2: number | null;
  set2Team1: number | null;
  set2Team2: number | null;
  set3Team1: number | null;
  set3Team2: number | null;
  round: string | null;
}
interface GamePlayerRow {
  gameId: string;
  playerId: string;
  team: number;
  player: number;
}
interface PlayerRow {
  id: string;
  memberId: string | null;
  firstName: string | null;
  lastName: string | null;
  gender: string | null;
}

async function selectRows<T extends object>(
  sequelize: Sequelize,
  sql: string,
  replacements: Record<string, unknown> = {}
): Promise<T[]> {
  for (const value of Object.values(replacements)) {
    if (Array.isArray(value) && value.length === 0) {
      return [];
    }
  }
  return sequelize.query<T>(sql, { type: QueryTypes.SELECT, replacements });
}

async function selectEvent(sequelize: Sequelize): Promise<EventRow> {
  const selector = process.env["SYNC_HARNESS_EVENT"];
  const season = Number(process.env["SYNC_HARNESS_SEASON"] ?? 2025);
  const [event] = selector
    ? await selectRows<EventRow>(
        sequelize,
        `SELECT id, name, "visualCode", season FROM event."EventCompetitions"
          WHERE "visualCode" IS NOT NULL AND (id::text = :selector OR "visualCode" = :selector OR name = :selector)`,
        { selector }
      )
    : await selectRows<EventRow>(
        sequelize,
        `SELECT e.id, e.name, e."visualCode", e.season
           FROM event."EventCompetitions" e
           JOIN event."SubEventCompetitions" s ON s."eventId" = e.id
           JOIN event."DrawCompetitions" d ON d."subeventId" = s.id
           JOIN event."EncounterCompetitions" c ON c."drawId" = d.id
          WHERE e.season = :season AND e."visualCode" IS NOT NULL
          GROUP BY e.id
         HAVING count(c.id) >= 300
          ORDER BY count(c.id) ASC
          LIMIT 1`,
        { season }
      );
  if (!event) {
    throw new Error(
      selector
        ? "SYNC_HARNESS_EVENT matches no competition event with a visual code"
        : `No competition event of season ${season} with a visual code and 300+ encounters`
    );
  }
  return event;
}

// #endregion

// #region fake Visual

type Coverage = Record<string, number>;

interface FakeVisualData {
  tournament: XmlTournament;
  subEvents: XmlTournamentEvent[];
  drawsBySubEvent: Map<string, XmlTournamentDraw[]>;
  drawByCode: Map<string, XmlTournamentDraw>;
  clubs: XmlClub[];
  teamsByCode: Map<string, XmlTeam>;
  teamMatchesByDraw: Map<string, XmlTeamMatch[]>;
  matchesByEncounter: Map<string, XmlMatch[]>;
  players: XmlPlayer[];
  coverage: Coverage;
}

/** The sync looks Visual codes up as `parseInt(code)`; key the fake the same way. */
const codeKey = (code: string | number | null | undefined) => `${parseInt(`${code}`, 10)}`;

const GENDER_BY_EVENT_TYPE: Record<string, XmlGenderID> = {
  [SubEventTypeEnum.M]: XmlGenderID.Male,
  [SubEventTypeEnum.F]: XmlGenderID.Female,
  [SubEventTypeEnum.MX]: XmlGenderID.Mixed,
  [SubEventTypeEnum.NATIONAL]: XmlGenderID.Mixed,
};

const DRAW_TYPE: Record<string, XmlDrawTypeID> = {
  [DrawType.KO]: XmlDrawTypeID.Elimination,
  [DrawType.POULE]: XmlDrawTypeID.RoundRobin,
  [DrawType.QUALIFICATION]: XmlDrawTypeID.QualificationTypeDraw,
};

const SCORE_STATUS: Record<string, XmlScoreStatus> = {
  [GameStatus.NORMAL]: XmlScoreStatus.Normal,
  [GameStatus.WALKOVER]: XmlScoreStatus.Walkover,
  [GameStatus.RETIREMENT]: XmlScoreStatus.Retirement,
  [GameStatus.DISQUALIFIED]: XmlScoreStatus.Disqualified,
  [GameStatus.NO_MATCH]: XmlScoreStatus["No Match"],
};

function matchType(gameType: string | null, teamType: string | null): XmlMatchTypeID {
  const female = teamType === SubEventTypeEnum.F;
  switch (gameType) {
    case GameType.S:
      return female ? XmlMatchTypeID.WS : XmlMatchTypeID.MS;
    case GameType.D:
      return female ? XmlMatchTypeID.WD : XmlMatchTypeID.MD;
    default:
      return XmlMatchTypeID.XD;
  }
}

function xmlSets(game: GameRow): XmlMatch["Sets"] {
  const raw = [
    [game.set1Team1, game.set1Team2],
    [game.set2Team1, game.set2Team2],
    [game.set3Team1, game.set3Team2],
  ];
  let last = -1;
  raw.forEach(([t1, t2], index) => {
    if (t1 != null || t2 != null) {
      last = index;
    }
  });
  if (last < 0) {
    return undefined;
  }
  // Absent values stay undefined, which the game step treats like null.
  const sets = raw.slice(0, last + 1).map(([t1, t2]) => ({
    Team1: t1 ?? undefined,
    Team2: t2 ?? undefined,
  })) as XmlSet[];
  return { Set: sets };
}

function xmlPlayer(player: PlayerRow | undefined): XmlPlayer | undefined {
  if (!player) {
    return undefined;
  }
  return {
    MemberID: player.memberId ?? undefined,
    Firstname: player.firstName ?? undefined,
    Lastname: player.lastName ?? undefined,
    GenderID:
      player.gender === "M"
        ? XmlGenderID.Male
        : player.gender === "F"
          ? XmlGenderID.Female
          : undefined,
  };
}

/**
 * Builds the Visual responses from the event's rows: every field the step
 * processors read or match on carries the value the database already holds.
 */
async function buildFakeVisual(sequelize: Sequelize, event: EventRow): Promise<FakeVisualData> {
  const now = new Date();
  const subEvents = await selectRows<SubEventRow>(
    sequelize,
    `SELECT id, name, "visualCode", "eventType", level FROM event."SubEventCompetitions" WHERE "eventId" = :eventId`,
    { eventId: event.id }
  );
  const draws = await selectRows<DrawRow>(
    sequelize,
    `SELECT id, name, "visualCode", size, type, "subeventId" FROM event."DrawCompetitions" WHERE "subeventId" IN (:ids)`,
    { ids: subEvents.map((s) => s.id) }
  );
  const drawIds = draws.map((d) => d.id);
  const entries = await selectRows<{ drawId: string; teamId: string }>(
    sequelize,
    `SELECT "drawId", "teamId" FROM event."Entries" WHERE "drawId" IN (:drawIds) AND "teamId" IS NOT NULL`,
    { drawIds }
  );
  const encounters = await selectRows<EncounterRow>(
    sequelize,
    `SELECT id, "drawId", "visualCode", date, "homeTeamId", "awayTeamId", "homeScore", "awayScore", finished
       FROM event."EncounterCompetitions" WHERE "drawId" IN (:drawIds)`,
    { drawIds }
  );
  const teamIds = [
    ...new Set([
      ...entries.map((e) => e.teamId),
      ...encounters.flatMap((e) => [e.homeTeamId, e.awayTeamId]).filter((id): id is string => !!id),
    ]),
  ];
  const teams = await selectRows<TeamRow>(
    sequelize,
    `SELECT id, name, "clubId" FROM public."Teams" WHERE id IN (:teamIds)`,
    { teamIds }
  );
  const clubs = await selectRows<ClubRow>(
    sequelize,
    `SELECT id, name, "clubId", state FROM public."Clubs" WHERE id IN (:clubIds)`,
    { clubIds: [...new Set(teams.map((t) => t.clubId).filter((id): id is string => !!id))] }
  );
  const encounterIds = encounters.map((e) => e.id);
  const games = await selectRows<GameRow>(
    sequelize,
    `SELECT id, "linkId", "visualCode", "order", "gameType", winner, status,
            "set1Team1", "set1Team2", "set2Team1", "set2Team2", "set3Team1", "set3Team2", round
       FROM event."Games" WHERE "linkId" IN (:encounterIds) AND "linkType" = 'competition'`,
    { encounterIds }
  );
  const gamePlayers = await selectRows<GamePlayerRow>(
    sequelize,
    `SELECT gp."gameId", gp."playerId", gp.team, gp.player
       FROM event."GamePlayerMemberships" gp
       JOIN event."Games" g ON g.id = gp."gameId"
      WHERE g."linkId" IN (:encounterIds) AND g."linkType" = 'competition'`,
    { encounterIds }
  );
  const players = await selectRows<PlayerRow>(
    sequelize,
    `SELECT id, "memberId", "firstName", "lastName", gender FROM public."Players" WHERE id IN (:playerIds)`,
    { playerIds: [...new Set(gamePlayers.map((gp) => gp.playerId))] }
  );

  const coverage: Coverage = {};
  const note = (key: string, amount = 1) => {
    coverage[key] = (coverage[key] ?? 0) + amount;
  };

  // Event and sub-events
  const tournament = {
    Code: event.visualCode,
    Name: event.name,
    StartDate: `${event.season}-09-01T00:00:00`,
  } as unknown as XmlTournament;

  const subEventById = new Map(subEvents.map((s) => [s.id, s]));
  const xmlSubEvents: XmlTournamentEvent[] = [];
  for (const subEvent of subEvents) {
    if (!subEvent.visualCode) {
      note("sub-events without a visual code (left out)");
      continue;
    }
    xmlSubEvents.push({
      Code: subEvent.visualCode,
      Name: subEvent.name,
      GenderID: GENDER_BY_EVENT_TYPE[subEvent.eventType ?? ""],
      LevelID: subEvent.level ?? undefined,
    });
  }

  // Draws, with one structure item per team that plays in the draw
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const teamCodeById = new Map<string, string>();
  const teamsByCode = new Map<string, XmlTeam>();
  for (const team of teams) {
    const code = `${teamCodeById.size + 1}`;
    teamCodeById.set(team.id, code);
    teamsByCode.set(code, { Code: code, Name: team.name ?? undefined });
  }

  const drawsBySubEvent = new Map<string, XmlTournamentDraw[]>();
  const drawByCode = new Map<string, XmlTournamentDraw>();
  const drawTeamIds = new Map<string, Set<string>>();
  for (const entry of entries) {
    drawTeamIds.set(entry.drawId, (drawTeamIds.get(entry.drawId) ?? new Set()).add(entry.teamId));
  }
  for (const encounter of encounters) {
    const ids = drawTeamIds.get(encounter.drawId) ?? new Set<string>();
    for (const id of [encounter.homeTeamId, encounter.awayTeamId]) {
      if (id) {
        if (!entries.some((e) => e.drawId === encounter.drawId && e.teamId === id)) {
          if (!ids.has(id)) {
            note("teams playing in a draw without a draw entry");
          }
        }
        ids.add(id);
      }
    }
    drawTeamIds.set(encounter.drawId, ids);
  }

  for (const draw of draws) {
    const subEvent = subEventById.get(draw.subeventId);
    if (!draw.visualCode || !subEvent?.visualCode) {
      note("draws without a visual code (left out)");
      continue;
    }
    const items = [...(drawTeamIds.get(draw.id) ?? [])].flatMap((teamId, index) => {
      const team = teamById.get(teamId);
      if (!team?.name) {
        note("teams without a name (left out of the draw structure)");
        return [];
      }
      return [
        { Code: `${index + 1}`, Team: { Code: teamCodeById.get(teamId) ?? "", Name: team.name } },
      ];
    });
    const xmlDraw: XmlTournamentDraw = {
      Code: draw.visualCode,
      Name: draw.name,
      EventCode: subEvent.visualCode,
      TypeID: DRAW_TYPE[draw.type ?? ""] ?? XmlDrawTypeID.RoundRobin,
      Size: draw.size ?? undefined,
      Structure: { Item: items },
    };
    const key = codeKey(subEvent.visualCode);
    drawsBySubEvent.set(key, [...(drawsBySubEvent.get(key) ?? []), xmlDraw]);
    drawByCode.set(codeKey(draw.visualCode), xmlDraw);
  }

  // Clubs of all teams
  const xmlClubs: XmlClub[] = clubs.map((club, index) => {
    if (club.clubId == null) {
      note("clubs without a club number");
    }
    return {
      Code: `${index + 1}`,
      Name: club.name ?? "",
      Number: club.clubId != null ? `${club.clubId}` : undefined,
      State: club.state ?? undefined,
    };
  });

  // Encounters (TeamMatch) per draw
  const drawById = new Map(draws.map((d) => [d.id, d]));
  const teamMatchesByDraw = new Map<string, XmlTeamMatch[]>();
  const encounterById = new Map(encounters.map((e) => [e.id, e]));
  for (const encounter of encounters) {
    const draw = drawById.get(encounter.drawId);
    if (!encounter.visualCode || !draw?.visualCode) {
      note("encounters without a visual code (left out)");
      continue;
    }
    const home = teamById.get(encounter.homeTeamId ?? "");
    const away = teamById.get(encounter.awayTeamId ?? "");
    if (!home?.name || !away?.name) {
      note("encounters without two named teams");
    }
    if (encounter.finished) {
      note("encounters finished (game merge skipped)");
    } else if (encounter.date && encounter.date <= now) {
      note("encounters past and not finished (game merge runs)");
    } else {
      note("encounters in the future or without a date");
    }
    const hasScore = encounter.homeScore != null || encounter.awayScore != null;
    const teamMatch = {
      Code: encounter.visualCode,
      MatchTime: encounter.date
        ? formatInTimeZone(encounter.date, "Europe/Brussels", VISUAL_TIME_FORMAT)
        : undefined,
      Team1: home?.name ? { Code: teamCodeById.get(home.id), Name: home.name } : undefined,
      Team2: away?.name ? { Code: teamCodeById.get(away.id), Name: away.name } : undefined,
      Sets: hasScore
        ? { Set: [{ Team1: encounter.homeScore, Team2: encounter.awayScore } as XmlSet] }
        : undefined,
    } as unknown as XmlTeamMatch;
    const key = codeKey(draw.visualCode);
    teamMatchesByDraw.set(key, [...(teamMatchesByDraw.get(key) ?? []), teamMatch]);
  }

  // Games (Match) per encounter, with their players
  const playerById = new Map(players.map((p) => [p.id, p]));
  const playersByGame = new Map<string, GamePlayerRow[]>();
  for (const gp of gamePlayers) {
    playersByGame.set(gp.gameId, [...(playersByGame.get(gp.gameId) ?? []), gp]);
  }
  const matchesByEncounter = new Map<string, XmlMatch[]>();
  for (const game of games) {
    const encounter = encounterById.get(game.linkId);
    if (!encounter?.visualCode) {
      continue;
    }
    if (!game.visualCode) {
      note("games without a visual code (local slots, left out)");
      continue;
    }
    const teamType = subEventById.get(drawById.get(encounter.drawId)?.subeventId ?? "")?.eventType;
    const slot = (team: number, player: number) =>
      xmlPlayer(
        playerById.get(
          playersByGame.get(game.id)?.find((gp) => gp.team === team && gp.player === player)
            ?.playerId ?? ""
        )
      );
    const match: XmlMatch = {
      Code: game.visualCode,
      MatchOrder: game.order ?? undefined,
      MatchTypeID: matchType(game.gameType, teamType ?? null),
      Winner: game.winner == null ? undefined : (WINNER_VALUE_MAPPING[game.winner] ?? game.winner),
      // Always present: an absent ScoreStatus counts as a Visual outcome.
      ScoreStatus: SCORE_STATUS[game.status ?? ""] ?? XmlScoreStatus.Normal,
      RoundName: game.round ?? undefined,
      Sets: xmlSets(game),
      Team1: { Player1: slot(1, 1), Player2: slot(1, 2) },
      Team2: { Player1: slot(2, 1), Player2: slot(2, 2) },
    };
    const key = codeKey(encounter.visualCode);
    matchesByEncounter.set(key, [...(matchesByEncounter.get(key) ?? []), match]);
  }

  for (const player of players) {
    if (!player.memberId) {
      note("players without a member id (matched by name)");
    }
  }

  coverage["sub-events"] = xmlSubEvents.length;
  coverage["draws"] = drawByCode.size;
  coverage["teams"] = teams.length;
  coverage["clubs"] = clubs.length;
  coverage["encounters"] = encounters.length;
  coverage["games"] = games.length;
  coverage["game player slots"] = gamePlayers.length;
  coverage["players"] = players.length;

  return {
    tournament,
    subEvents: xmlSubEvents,
    drawsBySubEvent,
    drawByCode,
    clubs: xmlClubs,
    teamsByCode,
    teamMatchesByDraw,
    matchesByEncounter,
    players: players.map((p) => xmlPlayer(p) as XmlPlayer),
    coverage,
  };
}

/** The nine VisualService GET methods the competition sync uses, served from memory. */
class FakeVisualService {
  readonly calls = new Map<string, number>();

  constructor(
    private readonly data: FakeVisualData,
    private readonly latencyMs = 0
  ) {}

  private async hit(method: string): Promise<void> {
    this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
    if (this.latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    }
  }

  async getTournament(tourneyId: string): Promise<XmlTournament | undefined> {
    await this.hit("getTournament");
    return tourneyId === this.data.tournament.Code ? this.data.tournament : undefined;
  }

  async getSubEvents(): Promise<XmlTournamentEvent[]> {
    await this.hit("getSubEvents");
    return structuredClone(this.data.subEvents);
  }

  async getDraws(_tourneyId: string, eventId: string | number): Promise<XmlTournamentDraw[]> {
    await this.hit("getDraws");
    return structuredClone(this.data.drawsBySubEvent.get(codeKey(eventId)) ?? []);
  }

  async getDraw(
    _tourneyId: string,
    drawId: string | number
  ): Promise<XmlTournamentDraw | undefined> {
    await this.hit("getDraw");
    const draw = this.data.drawByCode.get(codeKey(drawId));
    return draw ? structuredClone(draw) : undefined;
  }

  async getClubs(): Promise<XmlClub[]> {
    await this.hit("getClubs");
    return structuredClone(this.data.clubs);
  }

  async getTeam(_tourneyId: string, teamId: string | number): Promise<XmlTeam | undefined> {
    await this.hit("getTeam");
    const team = this.data.teamsByCode.get(`${teamId}`);
    return team ? structuredClone(team) : undefined;
  }

  async getGames(_tourneyId: string, drawId: string | number): Promise<XmlTeamMatch[]> {
    await this.hit("getGames");
    return structuredClone(this.data.teamMatchesByDraw.get(codeKey(drawId)) ?? []);
  }

  async getTeamMatch(_tourneyId: string, matchId: string | number): Promise<XmlMatch[]> {
    await this.hit("getTeamMatch");
    // The game step mutates the matches (Sets), so hand out copies.
    return structuredClone(this.data.matchesByEncounter.get(codeKey(matchId)) ?? []);
  }

  async getPlayers(): Promise<XmlPlayer[]> {
    await this.hit("getPlayers");
    return structuredClone(this.data.players);
  }
}

/** Any VisualService member the fake does not implement throws when called. */
function asVisualService(fake: FakeVisualService): VisualService {
  return new Proxy(fake, {
    get(target, prop, receiver) {
      if (typeof prop === "symbol" || prop === "then" || prop in target) {
        return Reflect.get(target, prop, receiver);
      }
      return () => {
        throw new Error(
          `VisualService.${prop} is not faked: the competition sync should not call it`
        );
      };
    },
  }) as unknown as VisualService;
}

/** An object that throws on any use, for dependencies the sync must not reach. */
function forbidden(label: string): object {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop === "symbol" || prop === "then") {
          return undefined;
        }
        throw new Error(`${label}.${prop} must not be reached by the sync harness`);
      },
    }
  );
}

/**
 * PointsService with its real points calculation and a queue that throws:
 * the sync only calls createRankingPointforGame, which does not use the queue.
 * BelgiumFlandersPointsService has no dependencies; it is loaded through
 * @badman/backend-ranking because the sync app does not depend on it directly.
 */
function createPointsService(): PointsService {
  const rankingEntry = require.resolve("@badman/backend-ranking");
  const pointsEntry = require.resolve("@badman/belgium-flanders-points", {
    paths: [dirname(rankingEntry)],
  });
  const { BelgiumFlandersPointsService } = require(pointsEntry) as {
    BelgiumFlandersPointsService: new () => object;
  };
  return new PointsService(
    forbidden("Bull queue") as never,
    new BelgiumFlandersPointsService() as never
  );
}

// #endregion

// #region report

interface StepReport {
  step: string;
  ms: number;
  dbMs: number;
  queries: number;
  select: number;
  insert: number;
  upsert: number;
  update: number;
  delete: number;
  other: number;
  outsideTxn: number;
  outsideTxnWrites: number;
  rows: Record<string, RowCounts>;
  statements: Record<string, StatementCounts>;
  selects: Record<string, number>;
  logs: Record<string, number>;
}

function toReport(step: string, bucket: Bucket): StepReport {
  return {
    step,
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
    rows: Object.fromEntries(bucket.rows),
    statements: Object.fromEntries(bucket.statements),
    selects: Object.fromEntries([...bucket.selects].sort((a, b) => b[1] - a[1])),
    logs: Object.fromEntries(bucket.logs),
  };
}

/**
 * Rows written in the steps that only write when the fake differs from the
 * database. The event step always updates the event's lastSync; that row is
 * left out.
 */
function fidelityRowsWritten(steps: StepReport[]): number {
  return steps
    .filter((s) => FIDELITY_STEPS.includes(s.step))
    .reduce(
      (acc, s) =>
        acc +
        Object.entries(s.rows).reduce((a, [table, r]) => {
          const lastSync = s.step === "event" && table === "event.EventCompetitions" ? 1 : 0;
          return a + r.ins + r.del + Math.max(0, r.upd - lastSync);
        }, 0),
      0
    );
}

function formatReport(args: {
  event: Pick<EventRow, "name" | "season">;
  coverage: Coverage;
  fixture: StepReport;
  steps: StepReport[];
  prefetch?: StepReport & { responses: number; misses: Record<string, number> };
  transactionMs: number;
  visualCalls: Record<string, number>;
  visualCallsInTransaction: Record<string, number>;
  rolledBack: boolean;
  error?: string;
}): string {
  const { event, coverage, fixture, steps } = args;
  const lines: string[] = [];
  const pad = (value: string | number, width: number) => `${value}`.padStart(width);
  const sum = (key: keyof StepReport) =>
    steps.reduce((acc, s) => acc + (typeof s[key] === "number" ? (s[key] as number) : 0), 0);

  lines.push("", "=== Competition sync harness (BAD-416) ===");
  lines.push(`Event: ${event.name} (season ${event.season})`);
  lines.push(
    `Fixture (outside the transaction): ${fixture.queries} queries, ${fixture.ms} ms. ` +
      Object.entries(coverage)
        .map(([k, v]) => `${k}: ${v}`)
        .join(", ")
  );

  const header = [
    "step",
    "wall ms",
    "sum q ms",
    "queries",
    "SELECT",
    "INSERT",
    "(upsert)",
    "UPDATE",
    "DELETE",
    "other",
    "no-txn",
  ];
  const widths = [20, 9, 9, 9, 8, 8, 9, 8, 8, 7, 7];
  const row = (cells: (string | number)[]) =>
    cells.map((c, i) => (i === 0 ? `${c}`.padEnd(widths[i]) : pad(c, widths[i]))).join("");
  lines.push("", row(header));
  for (const s of steps) {
    lines.push(
      row([
        s.step,
        s.ms,
        s.dbMs,
        s.queries,
        s.select,
        s.insert,
        s.upsert,
        s.update,
        s.delete,
        s.other,
        s.outsideTxn,
      ])
    );
  }
  lines.push(
    row([
      "TOTAL",
      sum("ms"),
      sum("dbMs"),
      sum("queries"),
      sum("select"),
      sum("insert"),
      sum("upsert"),
      sum("update"),
      sum("delete"),
      sum("other"),
      sum("outsideTxn"),
    ])
  );
  lines.push(
    "sum q ms: per-query times added up. Each time includes waiting for the one transaction connection, " +
      "so it exceeds wall ms when a step starts its queries all at once (D1)."
  );

  lines.push(
    "",
    "Rows written per step and table (pg_stat_xact_user_tables: +inserted ~updated -deleted)"
  );
  for (const s of steps) {
    for (const [table, r] of Object.entries(s.rows)) {
      lines.push(
        `  ${s.step.padEnd(20)}${table.padEnd(46)}${pad(`+${r.ins}`, 9)}${pad(`~${r.upd}`, 9)}${pad(`-${r.del}`, 9)}`
      );
    }
  }

  lines.push("", "Write statements per step and table (INSERT / UPDATE / DELETE)");
  for (const s of steps) {
    for (const [table, c] of Object.entries(s.statements)) {
      lines.push(
        `  ${s.step.padEnd(20)}${table.padEnd(46)}${pad(c.insert, 9)}${pad(c.update, 9)}${pad(c.delete, 9)}`
      );
    }
  }

  lines.push("", "SELECTs per step and table (first table in FROM; top 6 per step)");
  for (const s of steps) {
    for (const [table, count] of Object.entries(s.selects).slice(0, 6)) {
      lines.push(`  ${s.step.padEnd(20)}${table.padEnd(46)}${pad(count, 9)}`);
    }
  }

  lines.push("", "Log messages per step (counted, not printed)");
  for (const s of steps) {
    for (const [category, count] of Object.entries(s.logs)) {
      lines.push(`  ${s.step.padEnd(20)}${category.padEnd(60)}${pad(count, 7)}`);
    }
  }

  const calls = (counts: Record<string, number>) =>
    Object.entries(counts)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ") || "none";
  lines.push("");
  if (args.prefetch) {
    lines.push(
      `Prefetch (before the transaction, D6): ${args.prefetch.responses} Visual responses, ` +
        `${args.prefetch.queries} queries, ${args.prefetch.ms} ms. ` +
        `Calls it did not foresee: ${calls(args.prefetch.misses)}`
    );
  } else {
    lines.push("Prefetch: off (SYNC_HARNESS_PREFETCH=0)");
  }
  lines.push(`Transaction open: ${args.transactionMs} ms`);
  lines.push(`Visual calls: ${calls(args.visualCalls)}`);
  lines.push(`Visual calls while the transaction is open: ${calls(args.visualCallsInTransaction)}`);

  const fidelityRows = fidelityRowsWritten(steps);
  lines.push(
    `Fidelity: ${fidelityRows} rows inserted, updated or deleted in the ${FIDELITY_STEPS.join("/")} steps, ` +
      "apart from the event's lastSync (0 = the fake matches the database)"
  );
  const outsideWrites = sum("outsideTxnWrites");
  if (outsideWrites > 0) {
    lines.push(
      `WARNING: ${outsideWrites} write statements ran outside the sync transaction (they persist in the clone)`
    );
  }
  lines.push(
    args.rolledBack
      ? "Rollback check: the event's lastSync is unchanged after the rollback"
      : "Rollback check FAILED: the event's lastSync changed"
  );
  if (args.error) {
    lines.push(`The sync failed: ${args.error}`);
  }
  lines.push("");
  return lines.join("\n");
}

// #endregion

describeOrSkip("competition sync harness (BAD-416)", () => {
  const recorder = new Recorder();
  let sequelize: Sequelize;

  beforeAll(() => {
    const models = Object.values(databaseExports).filter(
      (m): m is ModelCtor => typeof m === "function" && m.prototype instanceof Model
    );
    sequelize = new Sequelize({
      dialect: "postgres",
      host: process.env["DB_IP"],
      port: Number(process.env["DB_PORT"] ?? 5432),
      username: process.env["DB_USER"],
      password: process.env["DB_PASSWORD"],
      database: process.env["SYNC_HARNESS_DB"],
      models,
      benchmark: true,
      logging: recorder.onQuery,
      // A query outside the transaction that waits on the transaction's locks
      // would hang forever; fail it instead.
      dialectOptions: { lock_timeout: 60_000, statement_timeout: 15 * 60_000 },
    });
  });

  afterAll(async () => {
    await sequelize?.close();
  });

  it(
    "counts the queries of one event sync",
    async () => {
      recorder.current = "fixture";
      const fixtureStart = performance.now();
      const event = await selectEvent(sequelize);
      const data = await buildFakeVisual(sequelize, event);
      recorder.bucket("fixture").ms = performance.now() - fixtureStart;

      const readLastSync = async () => {
        const [row] = await selectRows<{ lastSync: Date | null }>(
          sequelize,
          `SELECT "lastSync" FROM event."EventCompetitions" WHERE id = :id`,
          { id: event.id }
        );
        return row?.lastSync?.getTime() ?? null;
      };
      const lastSyncBefore = await readLastSync();

      const fake = new FakeVisualService(
        data,
        Number(process.env["SYNC_HARNESS_VISUAL_LATENCY_MS"] ?? 0)
      );
      const syncer = new CompetitionSyncer(
        asVisualService(fake),
        createPointsService(),
        new EncounterGamesGenerationService(sequelize)
      );

      // As SyncEventsProcessor does: fetch from Visual before the transaction (D6).
      const usePrefetch = process.env["SYNC_HARNESS_PREFETCH"] !== "0";
      let prefetched: Awaited<ReturnType<typeof prefetchCompetitionVisual>> | undefined;
      if (usePrefetch) {
        recorder.current = "prefetch";
        const prefetchStart = performance.now();
        prefetched = await prefetchCompetitionVisual(asVisualService(fake), data.tournament);
        recorder.bucket("prefetch").ms = performance.now() - prefetchStart;
      }
      const callsBefore = new Map(fake.calls);

      recorder.current = HARNESS;
      const transactionStart = performance.now();
      const transaction = await sequelize.transaction();
      let previousRows = new Map<string, RowCounts>();

      // Tag each step's queries, time it, and diff the transaction's row counts after it.
      const steps = (
        syncer.processor as unknown as {
          procesSteps: Map<string, { execute: (args?: unknown) => Promise<unknown> }>;
        }
      ).procesSteps;
      for (const [name, step] of steps) {
        const execute = step.execute;
        step.execute = async (args?: unknown) => {
          recorder.current = name;
          const start = performance.now();
          let result: unknown;
          try {
            result = await execute(args);
          } finally {
            recorder.bucket(name).ms += performance.now() - start;
            recorder.current = HARNESS;
          }
          // Only after a step that succeeded: after a database error the
          // transaction is aborted, and this query would hide the real error.
          const rows = await transactionRowStats(sequelize, transaction);
          recorder.bucket(name).rows = diffRows(rows, previousRows);
          previousRows = rows;
          return result;
        };
      }

      const logs = installLogCapture(recorder);
      let error: unknown;
      try {
        await syncer.process({
          transaction,
          xmlTournament: data.tournament,
          visualService: prefetched?.asVisualService(),
        });
      } catch (e) {
        error = e;
      } finally {
        recorder.current = HARNESS;
        logs.restore();
        await transaction.rollback();
      }
      const transactionMs = Math.round(performance.now() - transactionStart);

      const notRun = [...steps.keys()].filter((s) => !recorder.buckets.has(s));
      if (!error && notRun.length > 0) {
        error = new Error(
          `the sync stopped early; steps not run: ${notRun.join(", ")}. ` +
            "The fake data probably made a step return stop (e.g. a sub-event without a gender)"
        );
      }

      const rolledBack = (await readLastSync()) === lastSyncBefore;
      const stepNames = [...new Set([...STEP_ORDER, ...steps.keys()])].filter((s) =>
        recorder.buckets.has(s)
      );
      const report = {
        event: { name: event.name, season: event.season },
        coverage: data.coverage,
        fixture: toReport("fixture", recorder.bucket("fixture")),
        steps: stepNames.map((s) => toReport(s, recorder.bucket(s))),
        prefetch: prefetched
          ? {
              ...toReport("prefetch", recorder.bucket("prefetch")),
              responses: prefetched.size,
              misses: Object.fromEntries(prefetched.misses),
            }
          : undefined,
        transactionMs,
        visualCalls: Object.fromEntries(fake.calls),
        visualCallsInTransaction: Object.fromEntries(
          [...fake.calls]
            .map(([method, count]) => [method, count - (callsBefore.get(method) ?? 0)] as const)
            .filter(([, count]) => count > 0)
        ),
        rolledBack,
        error: error ? `${(error as Error)?.message ?? error}` : undefined,
      };
      process.stdout.write(formatReport(report));
      const jsonPath = process.env["SYNC_HARNESS_JSON"];
      if (jsonPath) {
        writeFileSync(jsonPath, JSON.stringify(report, null, 2));
      }

      expect(rolledBack).toBe(true);
      expect(report.steps.reduce((acc, s) => acc + s.outsideTxnWrites, 0)).toBe(0);
      expect(report.prefetch?.outsideTxnWrites ?? 0).toBe(0);
      // The prefetch must foresee the steps' Visual calls, apart from getTeam,
      // which it leaves to the live fallback: a miss means the prefetch and the
      // steps drifted and the call runs inside the transaction again.
      const unforeseen = Object.keys(report.prefetch?.misses ?? {}).filter((m) => m !== "getTeam");
      expect(unforeseen).toEqual([]);
      // Writes in these steps mean the fake does not match the database, so the
      // numbers do not describe a sync with nothing changed.
      expect(fidelityRowsWritten(report.steps)).toBe(0);
      if (error) {
        throw error;
      }
    },
    60 * 60_000
  );
});
