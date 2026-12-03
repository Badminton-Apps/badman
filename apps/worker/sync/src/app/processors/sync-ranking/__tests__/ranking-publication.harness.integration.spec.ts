import {
  QueryRecorder,
  RankingPlace,
  RankingSystem,
  bucketReport,
  connectHarnessDb,
  diffRows,
  formatBucketReports,
  harnessSkipReason,
  transactionRowStats,
} from "@badman/backend-database";
import { VisualService, XmlRankingPublicationPoint } from "@badman/backend-visual";
import { Queue } from "bull";
import { addDays, format } from "date-fns";
import { writeFileSync } from "fs";
import { performance } from "perf_hooks";
import { QueryTypes } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { RankingSyncer } from "../ranking-sync";

/**
 * Query-count harness for storing one ranking publication (BAD-417, spec 040
 * group E). Not a test of behaviour: it prints a report so every change to
 * the ranking workers has a before and after.
 *
 * How it works:
 * - Connects to a throwaway clone of the production copy (RANKING_HARNESS_DB),
 *   never to the dev or production database.
 * - Rebuilds the latest publication of the primary ranking system from the
 *   clone's own ranking places as fake Visual responses (level, points, rank
 *   per category), with a placeholder name instead of the player's.
 * - Stores it the way the ranking sync does (RankingSyncer's
 *   processSinglePublication), by default as a new publication one week
 *   later (RANKING_HARNESS_MODE=new: every place inserted, every last place
 *   moved on), or again on its own date (RANKING_HARNESS_MODE=existing).
 * - Runs in one transaction and always rolls it back.
 *
 * Nothing leaves the machine: Visual is faked and the ranking queue throws
 * when touched. The report holds aggregate counts only, no personal data.
 *
 * Run (from apps/worker/sync, dependencies built once with
 * `pnpm turbo run build --filter=worker-sync^...`):
 *   docker exec badman-next-postgres-1 createdb -U badman -T badman_prod_copy badman_s2_sync
 *   RUN_RANKING_HARNESS=1 RANKING_HARNESS_DB=badman_s2_sync pnpm exec jest ranking-publication.harness
 * Optional: RANKING_HARNESS_JSON=<file> writes the report as JSON.
 */

const reason = harnessSkipReason("RUN_RANKING_HARNESS", "RANKING_HARNESS_DB");
if (process.env["RUN_RANKING_HARNESS"] === "1" && reason) {
  console.warn(`Ranking publication harness skipped: ${reason}.`);
}
const describeOrSkip = reason ? describe.skip : describe;

/** The categories the sync asks Visual for, with made-up codes. */
const CATEGORIES = [
  { name: "HE/SM", code: "1", type: "single", gender: "M" },
  { name: "DE/SD", code: "2", type: "single", gender: "F" },
  { name: "HD/DM", code: "3", type: "double", gender: "M" },
  { name: "DD", code: "4", type: "double", gender: "F" },
  { name: "GD H/DX M", code: "5", type: "mix", gender: "M" },
  { name: "GD D/DX D", code: "6", type: "mix", gender: "F" },
] as const;

/** Pauses the sync makes on purpose: 100 ms after each category, 1 s between chunks of 500. */
const fixedPausesMs = (places: number) =>
  CATEGORIES.length * 100 + Math.max(0, Math.ceil(places / 500) - 1) * 1000;

interface PlaceRow {
  memberId: string;
  gender: "M" | "F";
  single: number | null;
  singlePoints: number | null;
  singleRank: number | null;
  double: number | null;
  doublePoints: number | null;
  doubleRank: number | null;
  mix: number | null;
  mixPoints: number | null;
  mixRank: number | null;
}

function fakePoints(rows: PlaceRow[]): Map<string, XmlRankingPublicationPoint[]> {
  const byCategory = new Map<string, XmlRankingPublicationPoint[]>();
  for (const category of CATEGORIES) {
    byCategory.set(
      category.code,
      rows
        .filter((r) => r.gender === category.gender && r[category.type] != null)
        .map((r) => ({
          Rank: r[`${category.type}Rank`] ?? 0,
          Level: r[category.type] ?? 12,
          Totalpoints: r[`${category.type}Points`] ?? 0,
          Player1: { MemberID: r.memberId, Name: "Harness Player" },
        })) as XmlRankingPublicationPoint[]
    );
  }
  return byCategory;
}

/** An object that throws on any use, for dependencies the harness must not reach. */
function forbidden(label: string): object {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop === "symbol" || prop === "then") {
          return undefined;
        }
        throw new Error(`${label}.${prop} must not be reached by the ranking harness`);
      },
    }
  );
}

describeOrSkip("ranking publication harness (BAD-417)", () => {
  const recorder = new QueryRecorder();
  let sequelize: Sequelize;

  beforeAll(() => {
    sequelize = connectHarnessDb("RANKING_HARNESS_DB", recorder);
  });

  afterAll(async () => {
    await sequelize?.close();
  });

  it(
    "counts the queries of storing one publication",
    async () => {
      const mode = process.env["RANKING_HARNESS_MODE"] === "existing" ? "existing" : "new";
      const system = await RankingSystem.findOne({ where: { primary: true } });
      if (!system) {
        throw new Error("No primary ranking system on the clone");
      }
      const [latest] = await sequelize.query<{ rankingDate: Date }>(
        `SELECT MAX("rankingDate") AS "rankingDate" FROM ranking."RankingPlaces" WHERE "systemId" = :systemId`,
        { type: QueryTypes.SELECT, replacements: { systemId: system.id } }
      );
      const rows = await sequelize.query<PlaceRow>(
        `SELECT p."memberId", p.gender,
                rp.single, rp."singlePoints", rp."singleRank",
                rp.double, rp."doublePoints", rp."doubleRank",
                rp.mix, rp."mixPoints", rp."mixRank"
           FROM ranking."RankingPlaces" rp
           JOIN public."Players" p ON p.id = rp."playerId"
          WHERE rp."systemId" = :systemId AND rp."rankingDate" = :date
            AND p."memberId" IS NOT NULL AND p.gender IN ('M', 'F')`,
        { type: QueryTypes.SELECT, replacements: { systemId: system.id, date: latest.rankingDate } }
      );
      const points = fakePoints(rows);

      const date = mode === "new" ? addDays(latest.rankingDate, 7) : latest.rankingDate;
      const publication = {
        usedForUpdate: false,
        code: "harness",
        name: `harness ${format(date, "yyyy-MM-dd")}`,
        year: format(date, "yyyy"),
        week: format(date, "II"),
        publicationDate: format(date, "yyyy-MM-dd"),
        visible: true,
        date,
      };

      const visual = {
        getPoints: async (_ranking: string, _publication: string, category: string) =>
          structuredClone(points.get(category) ?? []),
      } as unknown as VisualService;
      const syncer = new RankingSyncer(
        visual,
        forbidden("rankingQueue") as Queue,
        sequelize as unknown as ConstructorParameters<typeof RankingSyncer>[2]
      );

      // The last-place hook gets its own bucket.
      const updateLatestRankings = RankingPlace.updateLatestRankings;
      const spy = jest
        .spyOn(RankingPlace, "updateLatestRankings")
        .mockImplementation(async function (this: typeof RankingPlace, ...args) {
          const previous = recorder.current;
          recorder.current = "last places (hook)";
          const start = performance.now();
          try {
            return await updateLatestRankings.apply(this, args);
          } finally {
            recorder.bucket("last places (hook)").ms += performance.now() - start;
            recorder.current = previous;
          }
        });

      const stateBefore = await stateOf(sequelize, system.id, date);
      const transaction = await sequelize.transaction();
      let error: unknown;
      let stats: { places: number; newPlayers: number } | undefined;
      const start = performance.now();
      try {
        recorder.current = "publication";
        stats = await (
          syncer as unknown as {
            processSinglePublication: (...args: unknown[]) => Promise<typeof stats>;
          }
        ).processSinglePublication(
          publication,
          CATEGORIES.map(({ name, code }) => ({ name, code })),
          { visualCode: "harness", system, startDate: addDays(date, -365) },
          transaction,
          new Set<string>()
        );
      } catch (e) {
        error = e;
      } finally {
        recorder.current = null;
        recorder.bucket("publication").ms = performance.now() - start;
        if (!error) {
          recorder.bucket("publication").rows = diffRows(
            await transactionRowStats(sequelize, transaction),
            new Map()
          );
        }
        await transaction.rollback();
        spy.mockRestore();
      }

      const stateAfter = await stateOf(sequelize, system.id, date);
      const hook = recorder.bucket("last places (hook)");
      const publicationBucket = recorder.bucket("publication");
      // The publication bucket's wall time includes the hook and the fixed pauses.
      publicationBucket.ms -= hook.ms + fixedPausesMs(stats?.places ?? rows.length);

      const report = {
        mode,
        players: rows.length,
        places: stats?.places,
        phases: [
          bucketReport("publication", publicationBucket),
          bucketReport("last places (hook)", hook),
        ],
        rolledBack: stateAfter === stateBefore,
        error: error ? `${(error as Error)?.message ?? error}` : undefined,
      };
      process.stdout.write(
        [
          "",
          "=== Ranking publication harness (BAD-417) ===",
          `Mode: ${mode} (${rows.length} players with a place in the latest publication)`,
          "",
          formatBucketReports(report.phases),
          "wall ms of publication: without the hook and without the sync's fixed pauses.",
          report.rolledBack
            ? "Rollback check: the publication's places and the last places are unchanged"
            : "Rollback check FAILED: the publication's places or the last places changed",
          report.error ? `The sync failed: ${report.error}` : "",
          "",
        ].join("\n")
      );
      const jsonPath = process.env["RANKING_HARNESS_JSON"];
      if (jsonPath) {
        writeFileSync(jsonPath, JSON.stringify(report, null, 2));
      }

      expect(report.rolledBack).toBe(true);
      expect(report.phases.reduce((acc, p) => acc + p.outsideTxnWrites, 0)).toBe(0);
      if (error) {
        throw error;
      }
    },
    60 * 60_000
  );
});

/** The publication's place count and the newest last-place change, to check the rollback. */
async function stateOf(sequelize: Sequelize, systemId: string, date: Date): Promise<string> {
  const [row] = await sequelize.query<{ places: string; lastChange: Date | null }>(
    `SELECT (SELECT COUNT(*) FROM ranking."RankingPlaces" WHERE "systemId" = :systemId AND "rankingDate" = :date) AS places,
            (SELECT MAX("updatedAt") FROM ranking."RankingLastPlaces" WHERE "systemId" = :systemId) AS "lastChange"`,
    { type: QueryTypes.SELECT, replacements: { systemId, date } }
  );
  return `${row.places}/${row.lastChange?.toISOString()}`;
}
