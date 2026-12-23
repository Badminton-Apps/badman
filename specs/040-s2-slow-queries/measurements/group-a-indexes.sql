-- Group A candidate indexes, as measured on the copy (plain CREATE INDEX locally;
-- the migration uses CREATE INDEX CONCURRENTLY IF NOT EXISTS).
CREATE INDEX s2_players_sub ON public."Players" (sub) WHERE sub IS NOT NULL;
CREATE INDEX s2_notifications_unread ON personal."Notifications" ("sendToId") WHERE read = false;
CREATE INDEX s2_entries_team ON event."Entries" ("teamId");
CREATE INDEX s2_entries_draw ON event."Entries" ("drawId");
CREATE INDEX s2_entries_subevent ON event."Entries" ("subEventId");
CREATE INDEX s2_standings_entry ON event."Standings" ("entryId");
CREATE INDEX s2_ec_draw ON event."EncounterCompetitions" ("drawId");
CREATE INDEX s2_ec_home_team_date ON event."EncounterCompetitions" ("homeTeamId", date);
CREATE INDEX s2_ec_away_team_date ON event."EncounterCompetitions" ("awayTeamId", date);
CREATE INDEX s2_assemblies_encounter ON personal."Assemblies" ("encounterId");
CREATE INDEX s2_changes_encounter ON event."EncounterChanges" ("encounterId", "createdAt" DESC);
CREATE INDEX s2_change_dates_change ON event."EncounterChangeDates" ("encounterChangeId");
CREATE INDEX s2_tpm_team ON public."TeamPlayerMemberships" ("teamId");
CREATE INDEX s2_cpm_club ON public."ClubPlayerMemberships" ("clubId");
CREATE INDEX s2_games_played_at ON event."Games" ("playedAt");
CREATE INDEX s2_points_system_date ON ranking."RankingPoints" ("systemId", "rankingDate");
ANALYZE;
