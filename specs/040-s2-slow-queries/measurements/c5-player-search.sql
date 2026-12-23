-- C5: player search as SearchPlayer sends it (players(where) -> findAndCountAll):
-- every word must match first name, last name or member id with ILIKE '%word%'.
-- "jan peeters" stands for a typical two-word search; one-word search for comparison.

-- name: C5-count-two-words
SELECT count("Player"."id") AS "count" FROM "public"."Players" AS "Player"
WHERE (("Player"."memberId" IS NOT NULL AND "Player"."memberId" != '' AND "Player"."memberId" NOT ILIKE '%unknown%')
  AND (("Player"."firstName" ILIKE '%jan%' OR "Player"."lastName" ILIKE '%jan%' OR "Player"."memberId" ILIKE '%jan%')
   AND ("Player"."firstName" ILIKE '%peeters%' OR "Player"."lastName" ILIKE '%peeters%' OR "Player"."memberId" ILIKE '%peeters%')));

-- name: C5-rows-two-words
SELECT * FROM "public"."Players" AS "Player"
WHERE (("Player"."memberId" IS NOT NULL AND "Player"."memberId" != '' AND "Player"."memberId" NOT ILIKE '%unknown%')
  AND (("Player"."firstName" ILIKE '%jan%' OR "Player"."lastName" ILIKE '%jan%' OR "Player"."memberId" ILIKE '%jan%')
   AND ("Player"."firstName" ILIKE '%peeters%' OR "Player"."lastName" ILIKE '%peeters%' OR "Player"."memberId" ILIKE '%peeters%')))
LIMIT 100;

-- name: C5-rows-one-word
SELECT * FROM "public"."Players" AS "Player"
WHERE (("Player"."memberId" IS NOT NULL AND "Player"."memberId" != '' AND "Player"."memberId" NOT ILIKE '%unknown%')
  AND ("Player"."firstName" ILIKE '%peeters%' OR "Player"."lastName" ILIKE '%peeters%' OR "Player"."memberId" ILIKE '%peeters%'))
LIMIT 100;
