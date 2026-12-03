import {
  Player,
  QueryRecorder,
  RankingPlace,
  RankingSystem,
  bucketReport,
  connectHarnessDb,
  formatBucketReports,
  harnessSkipReason,
} from "@badman/backend-database";
import { writeFileSync } from "fs";
import moment from "moment";
import { performance } from "perf_hooks";
import { QueryTypes } from "sequelize";
import { Sequelize } from "sequelize-typescript";
import { BelgiumFlandersPlacesService } from "./belgium-flanders-places.service";

/**
 * Query-count harness for the places calculation (BAD-417, spec 040 group
 * E2). Not a test of behaviour: it prints a report so changes to the places
 * calculation have a before and after.
 *
 * How it works:
 * - Connects to a throwaway clone of the production copy (RANKING_HARNESS_DB),
 *   never to the dev or production database.
 * - Takes a fixed sample of players from the latest publication of the
 *   primary ranking system (RANKING_HARNESS_PLAYERS, default 300) and
 *   calculates their place one week after it, the way a places run does
 *   (PlaceService: one job per player, window of the system's period).
 * - Prints a fingerprint of the calculated places (by member id), so two
 *   versions of the code can be compared, and the queries per player.
 * - Runs in one transaction and always rolls it back.
 *
 * The report holds counts and a hash only, no personal data.
 *
 * Run (from packages/backend-belgium/flanders/places, dependencies built):
 *   RUN_RANKING_HARNESS=1 RANKING_HARNESS_DB=badman_s2_sync pnpm exec jest belgium-flanders-places.harness
 * Optional: RANKING_HARNESS_UPDATE=1 calculates as an update (levels may
 * change), RANKING_HARNESS_JSON=<file> writes the report as JSON.
 */

const reason = harnessSkipReason("RUN_RANKING_HARNESS", "RANKING_HARNESS_DB");
if (process.env["RUN_RANKING_HARNESS"] === "1" && reason) {
  console.warn(`Places harness skipped: ${reason}.`);
}
const describeOrSkip = reason ? describe.skip : describe;

// Every column in a fixed position: NULL becomes "-", so values cannot shift.
const FINGERPRINT_FIELDS = [
  'p."memberId"',
  ...["single", "double", "mix"].flatMap((t) => [`rp.${t}`, `rp."${t}Points"`]),
  ...["single", "double", "mix"].map((t) => `rp."${t}PointsDowngrade"`),
  ...["single", "double", "mix"].map((t) => `rp."${t}Inactive"`),
  'rp."updatePossible"',
];

describeOrSkip("places calculation harness (BAD-417)", () => {
  const recorder = new QueryRecorder();
  let sequelize: Sequelize;

  beforeAll(() => {
    sequelize = connectHarnessDb("RANKING_HARNESS_DB", recorder);
  });

  afterAll(async () => {
    await sequelize?.close();
  });

  it(
    "counts the queries of calculating places",
    async () => {
      const sampleSize = Number(process.env["RANKING_HARNESS_PLAYERS"] ?? 300);
      const updateRanking = process.env["RANKING_HARNESS_UPDATE"] === "1";
      const system = await RankingSystem.findOne({ where: { primary: true } });
      if (!system) {
        throw new Error("No primary ranking system on the clone");
      }
      const [latest] = await sequelize.query<{ rankingDate: Date }>(
        `SELECT MAX("rankingDate") AS "rankingDate" FROM ranking."RankingPlaces" WHERE "systemId" = :systemId`,
        { type: QueryTypes.SELECT, replacements: { systemId: system.id } }
      );
      // A fixed, spread sample: ordered by a hash of the id, not by name or activity.
      const sample = await sequelize.query<{ id: string }>(
        `SELECT rp."playerId" AS id FROM ranking."RankingPlaces" rp
          WHERE rp."systemId" = :systemId AND rp."rankingDate" = :date
          ORDER BY md5(rp."playerId"::text) LIMIT :limit`,
        {
          type: QueryTypes.SELECT,
          replacements: { systemId: system.id, date: latest.rankingDate, limit: sampleSize },
        }
      );
      const players = await Player.findAll({ where: { id: sample.map((s) => s.id) } });

      // As PlaceService.createUpdateRanking: window of the system's period up to the date.
      const calcDate = moment(latest.rankingDate).add(7, "days");
      const stop = calcDate.toDate();
      const start = moment(calcDate).subtract(system.periodAmount, system.periodUnit).toDate();

      const service = new BelgiumFlandersPlacesService();
      const transaction = await sequelize.transaction();
      // Sequelize sets the id at runtime but does not type it.
      recorder.transactionId = (transaction as unknown as { id: string }).id;
      let error: unknown;
      let fingerprint: { places: string; md5: string } | undefined;
      const begin = performance.now();
      try {
        recorder.current = "places";
        for (const player of players) {
          await service.newPlaceForPlayer(player, system, stop, start, {
            updateRanking,
            transaction,
          });
        }
        recorder.current = null;
        recorder.bucket("places").ms = performance.now() - begin;

        [fingerprint] = await sequelize.query<{ places: string; md5: string }>(
          `SELECT COUNT(*) AS places,
                  md5(string_agg(concat_ws('|', ${FINGERPRINT_FIELDS.map(
                    (f) => `coalesce(${f}::text, '-')`
                  ).join(", ")}), ',' ORDER BY p."memberId", rp."playerId")) AS md5
             FROM ranking."RankingPlaces" rp JOIN public."Players" p ON p.id = rp."playerId"
            WHERE rp."systemId" = :systemId AND rp."rankingDate" = :date`,
          {
            type: QueryTypes.SELECT,
            transaction,
            replacements: { systemId: system.id, date: stop },
          }
        );
      } catch (e) {
        error = e;
      } finally {
        recorder.current = null;
        await transaction.rollback();
      }

      const left = await RankingPlace.count({ where: { systemId: system.id, rankingDate: stop } });
      const places = recorder.bucket("places");
      const report = {
        players: players.length,
        updateRanking,
        window: { weeks: moment(stop).diff(start, "weeks") },
        phases: [bucketReport("places", places)],
        queriesPerPlayer: players.length ? places.queries / players.length : 0,
        fingerprint,
        rolledBack: left === 0,
        error: error ? `${(error as Error)?.message ?? error}` : undefined,
      };
      process.stdout.write(
        [
          "",
          "=== Places calculation harness (BAD-417) ===",
          `Players: ${players.length}, window ${report.window.weeks} weeks, update: ${updateRanking}`,
          "",
          formatBucketReports(report.phases),
          `Queries per player: ${report.queriesPerPlayer.toFixed(2)}`,
          `Result fingerprint: ${fingerprint?.places} places, ${fingerprint?.md5}`,
          report.rolledBack
            ? "Rollback check: no places left on the calculation date"
            : "Rollback check FAILED: places left on the calculation date",
          report.error ? `The calculation failed: ${report.error}` : "",
          "",
        ].join("\n")
      );
      const jsonPath = process.env["RANKING_HARNESS_JSON"];
      if (jsonPath) {
        writeFileSync(jsonPath, JSON.stringify(report, null, 2));
      }

      expect(report.rolledBack).toBe(true);
      expect(places.outsideTxnWrites).toBe(0);
      if (error) {
        throw error;
      }
    },
    60 * 60_000
  );
});
