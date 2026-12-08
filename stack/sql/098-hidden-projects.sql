-- Project alias and hidden projects (spec settings-onboarding M3). Idempotent. migrate applies it after 097-projects.sql.
-- - alias: the display name of a project. Filters and URLs keep the project name.
-- - hidden = 1: the row filters of the reader and agent users remove the data of the project (stack/clickhouse/users.d/idb.xml).
--   The data stays stored, and the collector still sends it.
ALTER TABLE ai.projects ADD COLUMN IF NOT EXISTS alias String DEFAULT '', ADD COLUMN IF NOT EXISTS hidden UInt8 DEFAULT 0;

-- The session IDs of the hidden projects, for the row filters of the tables that have no project column (users.d/idb.xml).
-- SQL SECURITY DEFINER runs the body as default, which has no row filter. A filtered user therefore gets the IDs that its own
-- filter removes from idb.agents. idb.agents has one row for each session and machine, so this read stays small.
CREATE OR REPLACE VIEW idb.hidden_sessions DEFINER = default SQL SECURITY DEFINER AS
SELECT DISTINCT session_id FROM idb.agents
WHERE project IN (SELECT project FROM ai.projects FINAL WHERE hidden = 1 AND deleted = 0);
