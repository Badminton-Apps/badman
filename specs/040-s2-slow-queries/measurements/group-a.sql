-- Group A: lookups that need an index. Parameters come from params.sql.
-- Run: ./measure.sh group-a.sql

-- name: A1-player-by-sub
SELECT * FROM public."Players" WHERE sub = :'some_sub' LIMIT 1;

-- name: A2-unread-notifications
SELECT * FROM personal."Notifications" WHERE "sendToId" = :'notified_player' AND read = false;

-- name: A3-entries-by-team
SELECT * FROM event."Entries" WHERE "teamId" = :'busy_team';

-- name: A3-entries-by-draw
SELECT * FROM event."Entries" WHERE "drawId" = :'big_draw';

-- name: A3-entries-by-subevent
SELECT * FROM event."Entries" WHERE "subEventId" = :'big_subevent';

-- name: A4-standing-by-entry
SELECT * FROM event."Standings" WHERE "entryId" = :'big_entry';

-- name: A5-encounters-by-draw
SELECT * FROM event."EncounterCompetitions" WHERE "drawId" = :'big_draw';

-- name: A5-encounters-by-team-season
SELECT * FROM event."EncounterCompetitions"
WHERE ("homeTeamId" = :'busy_team' OR "awayTeamId" = :'busy_team')
  AND date BETWEEN '2026-09-01' AND '2027-05-01';

-- name: A6-assemblies-by-encounter
SELECT * FROM personal."Assemblies" WHERE "encounterId" = :'assembled_encounter';

-- name: A7-changes-by-encounter
SELECT * FROM event."EncounterChanges" WHERE "encounterId" = :'changed_encounter' ORDER BY "createdAt" DESC LIMIT 1;

-- name: A7-change-dates-by-change
SELECT * FROM event."EncounterChangeDates" WHERE "encounterChangeId" = :'busy_change';

-- A8 measures the membership lookup alone; joining Players would hide the index's effect.
-- name: A8-team-players
SELECT "playerId" FROM public."TeamPlayerMemberships" WHERE "teamId" = :'big_team';

-- name: A8-club-players
SELECT "playerId" FROM public."ClubPlayerMemberships" WHERE "clubId" = :'big_club' AND confirmed = true;

-- name: A9-games-in-month
SELECT id FROM event."Games"
WHERE "playedAt" >= :'month_start' AND "playedAt" < (:'month_start'::timestamptz + interval '1 month');

-- name: A9-points-in-month
SELECT count(*) FROM ranking."RankingPoints"
WHERE "systemId" = :'primary_system'
  AND "rankingDate" >= :'month_start' AND "rankingDate" < (:'month_start'::timestamptz + interval '1 month');
