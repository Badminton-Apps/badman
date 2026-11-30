-- C1: dashboard query (playerEncounterCompetitions), old (before PR #1052) vs PR #1052 (merged, the base).
-- Copied verbatim from the resolver; :playerId replaced by a psql variable.

-- name: C1-old-heavy
SELECT DISTINCT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        LEFT JOIN "Teams" t_home ON ec."homeTeamId" = t_home.id
        LEFT JOIN "Teams" t_away ON ec."awayTeamId" = t_away.id
        LEFT JOIN "TeamPlayerMemberships" tpm_home ON t_home.id = tpm_home."teamId" AND tpm_home."playerId" = :'c1_heavy'
        LEFT JOIN "TeamPlayerMemberships" tpm_away ON t_away.id = tpm_away."teamId" AND tpm_away."playerId" = :'c1_heavy'
        LEFT JOIN event."Games" g ON g."linkId" = ec.id AND g."linkType" = 'competition'
        LEFT JOIN event."GamePlayerMemberships" gpm ON g.id = gpm."gameId" AND gpm."playerId" = :'c1_heavy'
        WHERE ec."date" IS NOT NULL
          AND (
            -- 1. Game Leader
            ec."gameLeaderId" = :'c1_heavy'
            OR
            -- 2. Temp Captains
            ec."tempHomeCaptainId" = :'c1_heavy'
            OR
            ec."tempAwayCaptainId" = :'c1_heavy'
            OR
            -- 3. Team Captains
            t_home."captainId" = :'c1_heavy'
            OR
            t_away."captainId" = :'c1_heavy'
            OR
            -- 4. Team Members (active memberships)
            (tpm_home."playerId" = :'c1_heavy'
             AND tpm_home."start" <= ec."date"
             AND (tpm_home."end" IS NULL OR tpm_home."end" >= ec."date"))
            OR
            (tpm_away."playerId" = :'c1_heavy'
             AND tpm_away."start" <= ec."date"
             AND (tpm_away."end" IS NULL OR tpm_away."end" >= ec."date"))
            OR
            -- 5. Game Players
            gpm."playerId" = :'c1_heavy'
          )
          AND (
            -- Must have exactly 8 completed games
            SELECT COUNT(*)
            FROM event."Games" g_count
            WHERE g_count."linkId" = ec.id
              AND g_count."linkType" = 'competition'
              AND g_count."winner" IS NOT NULL
              AND g_count."winner" != 0
          ) = 8;

-- name: C1-new-heavy
WITH completed AS (
          SELECT "linkId" AS id
          FROM event."Games"
          WHERE "linkType" = 'competition'
            AND "winner" IS NOT NULL
            AND "winner" != 0
          GROUP BY "linkId"
          HAVING COUNT(*) = 8
        )
        -- 1. Game leader / temp captains
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        WHERE ec."date" IS NOT NULL
          AND (
            ec."gameLeaderId" = :'c1_heavy'
            OR ec."tempHomeCaptainId" = :'c1_heavy'
            OR ec."tempAwayCaptainId" = :'c1_heavy'
          )
        UNION
        -- 2. Home team captain
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "Teams" t ON t.id = ec."homeTeamId" AND t."captainId" = :'c1_heavy'
        WHERE ec."date" IS NOT NULL
        UNION
        -- 3. Away team captain
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "Teams" t ON t.id = ec."awayTeamId" AND t."captainId" = :'c1_heavy'
        WHERE ec."date" IS NOT NULL
        UNION
        -- 4. Home team member (active membership)
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "TeamPlayerMemberships" tpm ON tpm."teamId" = ec."homeTeamId"
          AND tpm."playerId" = :'c1_heavy'
          AND tpm."start" <= ec."date"
          AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
        WHERE ec."date" IS NOT NULL
        UNION
        -- 5. Away team member (active membership)
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "TeamPlayerMemberships" tpm ON tpm."teamId" = ec."awayTeamId"
          AND tpm."playerId" = :'c1_heavy'
          AND tpm."start" <= ec."date"
          AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
        WHERE ec."date" IS NOT NULL
        UNION
        -- 6. Game player
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN event."Games" g ON g."linkId" = ec.id AND g."linkType" = 'competition'
        JOIN event."GamePlayerMemberships" gpm ON gpm."gameId" = g.id AND gpm."playerId" = :'c1_heavy'
        WHERE ec."date" IS NOT NULL;

-- name: C1-old-median
SELECT DISTINCT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        LEFT JOIN "Teams" t_home ON ec."homeTeamId" = t_home.id
        LEFT JOIN "Teams" t_away ON ec."awayTeamId" = t_away.id
        LEFT JOIN "TeamPlayerMemberships" tpm_home ON t_home.id = tpm_home."teamId" AND tpm_home."playerId" = :'c1_median'
        LEFT JOIN "TeamPlayerMemberships" tpm_away ON t_away.id = tpm_away."teamId" AND tpm_away."playerId" = :'c1_median'
        LEFT JOIN event."Games" g ON g."linkId" = ec.id AND g."linkType" = 'competition'
        LEFT JOIN event."GamePlayerMemberships" gpm ON g.id = gpm."gameId" AND gpm."playerId" = :'c1_median'
        WHERE ec."date" IS NOT NULL
          AND (
            -- 1. Game Leader
            ec."gameLeaderId" = :'c1_median'
            OR
            -- 2. Temp Captains
            ec."tempHomeCaptainId" = :'c1_median'
            OR
            ec."tempAwayCaptainId" = :'c1_median'
            OR
            -- 3. Team Captains
            t_home."captainId" = :'c1_median'
            OR
            t_away."captainId" = :'c1_median'
            OR
            -- 4. Team Members (active memberships)
            (tpm_home."playerId" = :'c1_median'
             AND tpm_home."start" <= ec."date"
             AND (tpm_home."end" IS NULL OR tpm_home."end" >= ec."date"))
            OR
            (tpm_away."playerId" = :'c1_median'
             AND tpm_away."start" <= ec."date"
             AND (tpm_away."end" IS NULL OR tpm_away."end" >= ec."date"))
            OR
            -- 5. Game Players
            gpm."playerId" = :'c1_median'
          )
          AND (
            -- Must have exactly 8 completed games
            SELECT COUNT(*)
            FROM event."Games" g_count
            WHERE g_count."linkId" = ec.id
              AND g_count."linkType" = 'competition'
              AND g_count."winner" IS NOT NULL
              AND g_count."winner" != 0
          ) = 8;

-- name: C1-new-median
WITH completed AS (
          SELECT "linkId" AS id
          FROM event."Games"
          WHERE "linkType" = 'competition'
            AND "winner" IS NOT NULL
            AND "winner" != 0
          GROUP BY "linkId"
          HAVING COUNT(*) = 8
        )
        -- 1. Game leader / temp captains
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        WHERE ec."date" IS NOT NULL
          AND (
            ec."gameLeaderId" = :'c1_median'
            OR ec."tempHomeCaptainId" = :'c1_median'
            OR ec."tempAwayCaptainId" = :'c1_median'
          )
        UNION
        -- 2. Home team captain
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "Teams" t ON t.id = ec."homeTeamId" AND t."captainId" = :'c1_median'
        WHERE ec."date" IS NOT NULL
        UNION
        -- 3. Away team captain
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "Teams" t ON t.id = ec."awayTeamId" AND t."captainId" = :'c1_median'
        WHERE ec."date" IS NOT NULL
        UNION
        -- 4. Home team member (active membership)
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "TeamPlayerMemberships" tpm ON tpm."teamId" = ec."homeTeamId"
          AND tpm."playerId" = :'c1_median'
          AND tpm."start" <= ec."date"
          AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
        WHERE ec."date" IS NOT NULL
        UNION
        -- 5. Away team member (active membership)
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN "TeamPlayerMemberships" tpm ON tpm."teamId" = ec."awayTeamId"
          AND tpm."playerId" = :'c1_median'
          AND tpm."start" <= ec."date"
          AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
        WHERE ec."date" IS NOT NULL
        UNION
        -- 6. Game player
        SELECT ec.id, ec."date"
        FROM event."EncounterCompetitions" ec
        INNER JOIN completed c ON c.id = ec.id
        JOIN event."Games" g ON g."linkId" = ec.id AND g."linkType" = 'competition'
        JOIN event."GamePlayerMemberships" gpm ON gpm."gameId" = g.id AND gpm."playerId" = :'c1_median'
        WHERE ec."date" IS NOT NULL;


-- Variant: narrow to the player's own encounters first, then check "8 completed games" per candidate.

-- name: C1-variant-heavy
WITH candidates AS (
  SELECT ec.id, ec."date" FROM event."EncounterCompetitions" ec
  WHERE ec."gameLeaderId" = :'c1_heavy' OR ec."tempHomeCaptainId" = :'c1_heavy' OR ec."tempAwayCaptainId" = :'c1_heavy'
  UNION
  SELECT ec.id, ec."date" FROM "Teams" t JOIN event."EncounterCompetitions" ec ON ec."homeTeamId" = t.id WHERE t."captainId" = :'c1_heavy'
  UNION
  SELECT ec.id, ec."date" FROM "Teams" t JOIN event."EncounterCompetitions" ec ON ec."awayTeamId" = t.id WHERE t."captainId" = :'c1_heavy'
  UNION
  SELECT ec.id, ec."date" FROM "TeamPlayerMemberships" tpm JOIN event."EncounterCompetitions" ec ON ec."homeTeamId" = tpm."teamId"
  WHERE tpm."playerId" = :'c1_heavy' AND tpm."start" <= ec."date" AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
  UNION
  SELECT ec.id, ec."date" FROM "TeamPlayerMemberships" tpm JOIN event."EncounterCompetitions" ec ON ec."awayTeamId" = tpm."teamId"
  WHERE tpm."playerId" = :'c1_heavy' AND tpm."start" <= ec."date" AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
  UNION
  SELECT ec.id, ec."date" FROM event."GamePlayerMemberships" gpm
  JOIN event."Games" g ON g.id = gpm."gameId" AND g."linkType" = 'competition'
  JOIN event."EncounterCompetitions" ec ON ec.id = g."linkId"
  WHERE gpm."playerId" = :'c1_heavy'
)
SELECT c.id, c."date" FROM candidates c
WHERE c."date" IS NOT NULL
  AND (SELECT count(*) FROM event."Games" g
       WHERE g."linkId" = c.id AND g."linkType" = 'competition' AND g."winner" IS NOT NULL AND g."winner" != 0) = 8;

-- name: C1-variant-median
WITH candidates AS (
  SELECT ec.id, ec."date" FROM event."EncounterCompetitions" ec
  WHERE ec."gameLeaderId" = :'c1_median' OR ec."tempHomeCaptainId" = :'c1_median' OR ec."tempAwayCaptainId" = :'c1_median'
  UNION
  SELECT ec.id, ec."date" FROM "Teams" t JOIN event."EncounterCompetitions" ec ON ec."homeTeamId" = t.id WHERE t."captainId" = :'c1_median'
  UNION
  SELECT ec.id, ec."date" FROM "Teams" t JOIN event."EncounterCompetitions" ec ON ec."awayTeamId" = t.id WHERE t."captainId" = :'c1_median'
  UNION
  SELECT ec.id, ec."date" FROM "TeamPlayerMemberships" tpm JOIN event."EncounterCompetitions" ec ON ec."homeTeamId" = tpm."teamId"
  WHERE tpm."playerId" = :'c1_median' AND tpm."start" <= ec."date" AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
  UNION
  SELECT ec.id, ec."date" FROM "TeamPlayerMemberships" tpm JOIN event."EncounterCompetitions" ec ON ec."awayTeamId" = tpm."teamId"
  WHERE tpm."playerId" = :'c1_median' AND tpm."start" <= ec."date" AND (tpm."end" IS NULL OR tpm."end" >= ec."date")
  UNION
  SELECT ec.id, ec."date" FROM event."GamePlayerMemberships" gpm
  JOIN event."Games" g ON g.id = gpm."gameId" AND g."linkType" = 'competition'
  JOIN event."EncounterCompetitions" ec ON ec.id = g."linkId"
  WHERE gpm."playerId" = :'c1_median'
)
SELECT c.id, c."date" FROM candidates c
WHERE c."date" IS NOT NULL
  AND (SELECT count(*) FROM event."Games" g
       WHERE g."linkId" = c.id AND g."linkType" = 'competition' AND g."winner" IS NOT NULL AND g."winner" != 0) = 8;
