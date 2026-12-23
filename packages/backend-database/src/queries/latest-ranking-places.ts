import { brusselsDayRange, CalendarDate } from "@badman/utils";
import { QueryTypes, Transaction } from "sequelize";
import { RankingPlace } from "../models";

/** The fields of a ranking place that the lookup returns. */
export interface LatestRankingPlace {
  id: string;
  playerId: string;
  rankingDate: Date;
  single: number | null;
  double: number | null;
  mix: number | null;
  updatePossible: boolean;
}

export interface FindLatestRankingPlacesOptions {
  playerIds: string[];
  /** Required: every lookup names its ranking system. */
  systemId: string;
  /** Last publication date to consider, included. */
  onOrBefore: CalendarDate;
  /** First publication date to consider, included. */
  onOrAfter?: CalendarDate;
  /** Only update publications (`updatePossible`), the ones that can change a level. */
  updatePossibleOnly?: boolean;
  transaction?: Transaction;
}

type Row = {
  id: string;
  playerId: string;
  rankingDate: Date | string;
  single: number | null;
  double: number | null;
  mix: number | null;
  updatePossible: boolean | number | null;
};

/**
 * "A player's place at date X for ranking system Y": the newest place per
 * player whose publication date lies in the range, in one query for all players
 * (spec 039, contracts/ranking-lookup.md).
 *
 * Calendar dates become instants with `brusselsDayRange`, so a publication
 * stored at midnight UTC or at midnight Brussels counts for its calendar date.
 * Players without a matching place are absent from the map; callers keep their
 * own fallback.
 *
 * On Postgres every player gets one indexed top-1 lookup (`LATERAL ... LIMIT 1`
 * on `ranking_places_system_player_date_idx`), so the query reads only the rows
 * it returns instead of each player's whole history (S2 research C2: 26,620 →
 * 511 pages for a club). SQLite, used by the unit specs, keeps `ROW_NUMBER()`,
 * which returns the same rows (a player has one place per date and system).
 */
export async function findLatestRankingPlaces(
  options: FindLatestRankingPlacesOptions
): Promise<Map<string, LatestRankingPlace>> {
  const { systemId, onOrBefore, onOrAfter, updatePossibleOnly = false, transaction } = options;
  const playerIds = [...new Set(options.playerIds)];
  if (playerIds.length === 0) {
    return new Map();
  }

  const sequelize = RankingPlace.sequelize;
  if (!sequelize) {
    throw new Error("RankingPlace.sequelize is not initialized");
  }

  const { start, endExclusive } = brusselsDayRange({
    from: onOrAfter ?? onOrBefore,
    to: onOrBefore,
  });

  const conditions = (column: (name: string) => string) => {
    const list = [`${column("systemId")} = :systemId`, `${column("rankingDate")} < :endExclusive`];
    if (onOrAfter) {
      list.push(`${column("rankingDate")} >= :start`);
    }
    if (updatePossibleOnly) {
      list.push(`${column("updatePossible")} = :updatePossible`);
    }
    return list.join(" AND ");
  };

  // Quotes "ranking"."RankingPlaces" on Postgres and `ranking.RankingPlaces` on SQLite.
  const queryGenerator = sequelize.getQueryInterface().queryGenerator as {
    quoteTable(table: ReturnType<typeof RankingPlace.getTableName>): string;
  };
  const table = queryGenerator.quoteTable(RankingPlace.getTableName());
  const columns = ["id", "playerId", "rankingDate", "single", "double", "mix", "updatePossible"];
  const fields = columns.map((name) => `"${name}"`).join(", ");
  const sql =
    sequelize.getDialect() === "postgres"
      ? `SELECT "latest".*
         FROM unnest(ARRAY[:playerIds]::uuid[]) AS "player"("id")
         CROSS JOIN LATERAL (
           SELECT ${columns.map((name) => `"place"."${name}"`).join(", ")}
           FROM ${table} AS "place"
           WHERE "place"."playerId" = "player"."id"
             AND ${conditions((name) => `"place"."${name}"`)}
           ORDER BY "place"."rankingDate" DESC LIMIT 1
         ) AS "latest"`
      : `SELECT ${fields}
         FROM (
           SELECT ${fields},
                  ROW_NUMBER() OVER (PARTITION BY "playerId" ORDER BY "rankingDate" DESC) AS "rowNumber"
           FROM ${table}
           WHERE "playerId" IN (:playerIds) AND ${conditions((name) => `"${name}"`)}
         ) AS "ranked"
         WHERE "rowNumber" = 1`;
  const rows = await sequelize.query<Row>(sql, {
    type: QueryTypes.SELECT,
    replacements: {
      systemId,
      playerIds,
      start: utcTimestamp(start),
      endExclusive: utcTimestamp(endExclusive),
      updatePossible: true,
    },
    transaction,
  });

  return new Map(
    rows.map((row) => [
      row.playerId,
      {
        id: row.id,
        playerId: row.playerId,
        rankingDate: toDate(row.rankingDate),
        single: row.single,
        double: row.double,
        mix: row.mix,
        updatePossible: !!row.updatePossible,
      },
    ])
  );
}

/**
 * A bound as `YYYY-MM-DD HH:mm:ss.SSS +00:00`, the format Sequelize stores dates
 * in on SQLite. Sequelize formats a Date replacement in the process timezone,
 * and SQLite compares the stored text, so a Date would compare wrongly outside
 * UTC. Postgres reads this text as the same instant.
 */
function utcTimestamp(at: Date): string {
  return at.toISOString().replace("T", " ").replace("Z", " +00:00");
}

/** Postgres returns a Date; SQLite returns `YYYY-MM-DD HH:mm:ss.SSS +00:00`. */
function toDate(value: Date | string): Date {
  if (value instanceof Date) {
    return value;
  }
  const sqlite = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?) ?([+-]\d{2}:\d{2}|Z)?$/.exec(
    value
  );
  return new Date(sqlite ? `${sqlite[1]}T${sqlite[2]}${sqlite[3] ?? "Z"}` : value);
}
