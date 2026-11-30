-- C2: enrollment ranking lookup, the newest place per player on or before 10 June 2026 (Brussels).
-- Production today (index-calculation.service.ts), S3 findLatestRankingPlaces (ROW_NUMBER),
-- and two variants that take one row per player from (systemId, playerId, rankingDate DESC).
-- The production query keeps today's bound (<= 10 June 00:00 Brussels); the others use the S3
-- bound (all of 10 June in Brussels). Publications are stored at midnight Brussels time, so both pick the same places.

-- name: C2-production-distinct-on
SELECT DISTINCT ON ("playerId") "playerId", "single", "double", "mix"
FROM ranking."RankingPlaces"
WHERE "systemId" = :'primary_system' AND "rankingDate" <= '2026-06-10 00:00:00.000 +02:00'
  AND "playerId" IN (:c2_players)
ORDER BY "playerId", "rankingDate" DESC;

-- name: C2-s3-row-number
SELECT "id", "playerId", "rankingDate", "single", "double", "mix", "updatePossible"
FROM (
  SELECT "id", "playerId", "rankingDate", "single", "double", "mix", "updatePossible",
         ROW_NUMBER() OVER (PARTITION BY "playerId" ORDER BY "rankingDate" DESC) AS "rowNumber"
  FROM ranking."RankingPlaces"
  WHERE "systemId" = :'primary_system' AND "playerId" IN (:c2_players)
    AND "rankingDate" < '2026-06-10 22:00:00.000 +00:00'
) AS "ranked"
WHERE "rowNumber" = 1;

-- name: C2-variant-lateral
SELECT rp."id", rp."playerId", rp."rankingDate", rp."single", rp."double", rp."mix", rp."updatePossible"
FROM unnest(ARRAY[:c2_players]::uuid[]) AS p(id)
CROSS JOIN LATERAL (
  SELECT * FROM ranking."RankingPlaces" x
  WHERE x."systemId" = :'primary_system' AND x."playerId" = p.id
    AND x."rankingDate" < '2026-06-10 22:00:00.000 +00:00'
  ORDER BY x."rankingDate" DESC LIMIT 1
) rp;

-- name: C2-variant-portable
SELECT rp."id", rp."playerId", rp."rankingDate", rp."single", rp."double", rp."mix", rp."updatePossible"
FROM ranking."RankingPlaces" rp
WHERE rp."id" IN (
  SELECT (SELECT x."id" FROM ranking."RankingPlaces" x
          WHERE x."systemId" = :'primary_system' AND x."playerId" = p."id"
            AND x."rankingDate" < '2026-06-10 22:00:00.000 +00:00'
          ORDER BY x."rankingDate" DESC LIMIT 1)
  FROM public."Players" p WHERE p."id" IN (:c2_players)
);
