-- Representative parameters for the measurements, picked by query so no ids are stored.
-- Loaded by measure.sh with \gset; each value is the "largest" case of its kind.
\set QUIET on
SELECT id AS primary_system FROM ranking."RankingSystems" WHERE "primary" = true LIMIT 1 \gset
SELECT "drawId" AS big_draw FROM event."EncounterCompetitions" WHERE "drawId" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1 \gset
SELECT "subEventId" AS big_subevent FROM event."Entries" WHERE "subEventId" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1 \gset
SELECT "homeTeamId" AS busy_team FROM event."EncounterCompetitions" WHERE "homeTeamId" IS NOT NULL GROUP BY 1 ORDER BY max(date) DESC, count(*) DESC, 1 LIMIT 1 \gset
SELECT "teamId" AS big_team FROM public."TeamPlayerMemberships" GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1 \gset
SELECT "clubId" AS big_club FROM public."ClubPlayerMemberships" GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1 \gset
SELECT "sendToId" AS notified_player FROM personal."Notifications" WHERE read = false GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1 \gset
SELECT sub AS some_sub FROM public."Players" WHERE sub IS NOT NULL ORDER BY "createdAt" DESC, sub LIMIT 1 \gset
SELECT "encounterId" AS assembled_encounter FROM personal."Assemblies" WHERE "encounterId" IS NOT NULL ORDER BY "updatedAt" DESC, 1 LIMIT 1 \gset
SELECT "encounterId" AS changed_encounter FROM event."EncounterChanges" ORDER BY "updatedAt" DESC, 1 LIMIT 1 \gset
SELECT "encounterChangeId" AS busy_change FROM event."EncounterChangeDates" WHERE "encounterChangeId" IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1 \gset
SELECT id AS big_entry FROM event."Entries" WHERE "drawId" = :'big_draw' ORDER BY id LIMIT 1 \gset
SELECT date_trunc('month', max("playedAt")) - interval '1 month' AS month_start FROM event."Games" WHERE "playedAt" < now() \gset
-- C1: the most active competition player since 2025-09-01 (worst realistic case) and a median one.
WITH c AS (SELECT gpm."playerId", count(*) n FROM event."GamePlayerMemberships" gpm JOIN event."Games" g ON g.id = gpm."gameId" AND g."linkType" = 'competition' WHERE g."playedAt" >= '2025-09-01' GROUP BY 1)
SELECT (SELECT "playerId" FROM c ORDER BY n DESC, 1 LIMIT 1) AS c1_heavy,
       (SELECT "playerId" FROM c ORDER BY n, 1 OFFSET (SELECT count(*) / 2 FROM c) LIMIT 1) AS c1_median \gset
-- C2: the players of the club with the most teams in the newest season (as GetClubTeams sends them).
SELECT string_agg(DISTINCT quote_literal(m."playerId"), ',') AS c2_players, count(DISTINCT m."playerId") AS c2_count
FROM public."TeamPlayerMemberships" m JOIN public."Teams" t ON t.id = m."teamId"
WHERE t."clubId" = (SELECT "clubId" FROM public."Teams" WHERE season = (SELECT max(season) FROM public."Teams") GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1)
  AND t.season = (SELECT max(season) FROM public."Teams") \gset
