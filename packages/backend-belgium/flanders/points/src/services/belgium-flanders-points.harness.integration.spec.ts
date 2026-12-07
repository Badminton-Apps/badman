import {
  DrawCompetition,
  DrawTournament,
  EncounterCompetition,
  Game,
  Player,
  QueryRecorder,
  RankingPoint,
  RankingSystem,
  bucketReport,
  connectHarnessDb,
  formatBucketReports,
  harnessSkipReason,
} from "@badman/backend-database";
import { writeFileSync } from "fs";
import { performance } from "perf_hooks";
import { Op, QueryTypes, Transaction } from "sequelize";
import { BelgiumFlandersPointsService } from "./belgium-flanders-points.service";

/**
 * Query-count harness for the points calculation (BAD-417, spec 040 group
 * E3). Not a test of behaviour: it prints a report so changes to the points
 * calculation have a before and after.
 *
 * How it works:
 * - Connects to a throwaway clone of the production copy (RANKING_HARNESS_DB),
 *   never to the dev or production database.
 * - Repeats the last weekly points run of the primary ranking system, the way
 *   PointsService.createRankingPointsForPeriod does: clear the points of the
 *   week, take the week's games of the system's groups, and run one
 *   CalculatePoint job per game (the job loads the game with its players and
 *   the system, then calls createRankingPointforGame).
 * - With RANKING_HARNESS_MODE=existing it skips the clearing, so every game
 *   still has its points: the case of the sync worker and the API, which
 *   recalculate the points of games that already have them.
 * - Prints a fingerprint of the week's points (by game id and member id), so
 *   two versions of the code can be compared, and the queries per game.
 * - Runs in one transaction and always rolls it back. The jobs run outside a
 *   transaction in production; here they use the harness transaction.
 *
 * The report holds counts and a hash only, no personal data.
 *
 * Run (from packages/backend-belgium/flanders/points, dependencies built):
 *   RUN_RANKING_HARNESS=1 RANKING_HARNESS_DB=badman_s2_sync pnpm exec jest belgium-flanders-points.harness
 * Optional: RANKING_HARNESS_MODE=existing, RANKING_HARNESS_JSON=<file> writes
 * the report as JSON.
 */

const reason = harnessSkipReason("RUN_RANKING_HARNESS", "RANKING_HARNESS_DB");
if (process.env["RUN_RANKING_HARNESS"] === "1" && reason) {
  console.warn(`Points harness skipped: ${reason}.`);
}
const describeOrSkip = reason ? describe.skip : describe;

const UNIT_DAYS: Record<string, number> = { days: 1, weeks: 7 };

describeOrSkip("points calculation harness (BAD-417)", () => {
  const recorder = new QueryRecorder();
  let sequelize: ReturnType<typeof connectHarnessDb>;

  beforeAll(() => {
    sequelize = connectHarnessDb("RANKING_HARNESS_DB", recorder);
  });

  afterAll(async () => {
    await sequelize?.close();
  });

  /** md5 of the week's points of the system, by game id and member id. */
  async function fingerprintOf(
    systemId: string,
    gameIds: string[],
    transaction?: Transaction
  ): Promise<{ points: string; md5: string }> {
    const [row] = await sequelize.query<{ points: string; md5: string }>(
      `SELECT COUNT(*) AS points,
              md5(string_agg(concat_ws('|', rp."gameId", coalesce(p."memberId", '-'),
                coalesce(rp.points::text, '-'), coalesce(rp."differenceInLevel"::text, '-'),
                coalesce(rp."rankingDate"::text, '-')),
                ',' ORDER BY rp."gameId", p."memberId", rp."playerId")) AS md5
         FROM ranking."RankingPoints" rp JOIN public."Players" p ON p.id = rp."playerId"
        WHERE rp."systemId" = :systemId AND rp."gameId" IN (:gameIds)`,
      { type: QueryTypes.SELECT, transaction, replacements: { systemId, gameIds } }
    );
    return row;
  }

  it(
    "counts the queries of calculating points",
    async () => {
      const existing = process.env["RANKING_HARNESS_MODE"] === "existing";
      const system = await RankingSystem.findOne({ where: { primary: true } });
      if (!system?.calculationLastUpdate) {
        throw new Error("No primary ranking system with a last calculation on the clone");
      }
      const unitDays = UNIT_DAYS[system.calculationIntervalUnit ?? ""];
      if (!unitDays) {
        throw new Error(`Unsupported calculation interval ${system.calculationIntervalUnit}`);
      }
      // As createRankingPointsForPeriod: one interval up to the calculation date,
      // in local time (Europe/Brussels in the tests), as moment's subtract,
      // so a week across a daylight saving change matches the points run.
      const stop = new Date(system.calculationLastUpdate);
      const start = new Date(stop);
      start.setDate(start.getDate() - (system.calculationIntervalAmount ?? 1) * unitDays);

      // The week's games of the system's groups, as PointsService._getGames.
      const subEventsC: string[] = [];
      const subEventsT: string[] = [];
      for (const group of await system.getRankingGroups()) {
        subEventsC.push(
          ...(await group.getSubEventCompetitions({ attributes: ["id"] })).map((s) => s.id)
        );
        subEventsT.push(
          ...(await group.getSubEventTournaments({ attributes: ["id"] })).map((s) => s.id)
        );
      }
      const playedAt = { [Op.between]: [start, stop] };
      const games = [
        ...(await Game.findAll({
          where: { playedAt },
          attributes: ["id"],
          include: [
            {
              model: EncounterCompetition,
              required: true,
              attributes: ["id"],
              include: [
                {
                  model: DrawCompetition,
                  required: true,
                  attributes: ["id"],
                  where: { subeventId: subEventsC },
                },
              ],
            },
          ],
        })),
        ...(await Game.findAll({
          where: { playedAt },
          attributes: ["id"],
          include: [
            {
              model: DrawTournament,
              required: true,
              attributes: ["id"],
              where: { subeventId: subEventsT },
            },
          ],
        })),
      ];
      const gameIds = games.map((g) => g.id);
      if (gameIds.length === 0) {
        throw new Error("No games in the last calculation interval on the clone");
      }
      const before = await fingerprintOf(system.id, gameIds);

      const service = new BelgiumFlandersPointsService();
      const transaction = await sequelize.transaction();
      // Sequelize sets the id at runtime but does not type it.
      recorder.transactionId = (transaction as unknown as { id: string }).id;
      let error: unknown;
      let fingerprint: { points: string; md5: string } | undefined;
      try {
        if (!existing) {
          recorder.current = "clear";
          const begin = performance.now();
          await RankingPoint.destroy({
            where: { systemId: system.id, rankingDate: { [Op.between]: [start, stop] } },
            transaction,
          });
          recorder.bucket("clear").ms = performance.now() - begin;
        }

        let jobMs = 0;
        let pointsMs = 0;
        for (const gameId of gameIds) {
          // As PointProcessor: load the game with its players and the system.
          recorder.current = "job";
          let begin = performance.now();
          const game = await Game.findByPk(gameId, { include: [{ model: Player }], transaction });
          const jobSystem = await RankingSystem.findByPk(system.id, { transaction });
          jobMs += performance.now() - begin;
          if (!game || !jobSystem) {
            throw new Error("Game or system not found");
          }

          recorder.current = "points";
          begin = performance.now();
          await service.createRankingPointforGame(jobSystem, game, { transaction });
          pointsMs += performance.now() - begin;
        }
        recorder.current = null;
        recorder.bucket("job").ms = jobMs;
        recorder.bucket("points").ms = pointsMs;

        fingerprint = await fingerprintOf(system.id, gameIds, transaction);
      } catch (e) {
        error = e;
      } finally {
        recorder.current = null;
        await transaction.rollback();
      }

      const after = await fingerprintOf(system.id, gameIds);
      const phases = [
        ...(existing ? [] : [bucketReport("clear", recorder.bucket("clear"))]),
        bucketReport("job", recorder.bucket("job")),
        bucketReport("points", recorder.bucket("points")),
      ];
      const perGame =
        (recorder.bucket("job").queries + recorder.bucket("points").queries) / gameIds.length;
      const report = {
        games: gameIds.length,
        mode: existing ? "existing" : "cleared",
        window: { start: start.toISOString(), stop: stop.toISOString() },
        phases,
        queriesPerGame: perGame,
        pointQueriesPerGame: recorder.bucket("points").queries / gameIds.length,
        fingerprint,
        rolledBack: before.md5 === after.md5 && before.points === after.points,
        error: error ? `${(error as Error)?.message ?? error}` : undefined,
      };
      process.stdout.write(
        [
          "",
          "=== Points calculation harness (BAD-417) ===",
          `Games: ${gameIds.length}, mode: ${report.mode}, ${report.window.start} to ${report.window.stop}`,
          "",
          formatBucketReports(phases),
          `Queries per game: ${perGame.toFixed(2)} (points calculation ${report.pointQueriesPerGame.toFixed(2)})`,
          `Result fingerprint: ${fingerprint?.points} points, ${fingerprint?.md5}`,
          report.rolledBack
            ? "Rollback check: the week's points are as before"
            : "Rollback check FAILED: the week's points changed",
          report.error ? `The calculation failed: ${report.error}` : "",
          "",
        ].join("\n")
      );
      const jsonPath = process.env["RANKING_HARNESS_JSON"];
      if (jsonPath) {
        writeFileSync(jsonPath, JSON.stringify(report, null, 2));
      }

      expect(report.rolledBack).toBe(true);
      for (const name of ["clear", "job", "points"]) {
        expect(recorder.bucket(name).outsideTxnWrites).toBe(0);
      }
      if (error) {
        throw error;
      }
    },
    60 * 60_000
  );
});
