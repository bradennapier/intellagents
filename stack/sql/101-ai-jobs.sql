-- AI jobs (spec settings-onboarding M5). Idempotent. migrate applies it after 098-hidden-projects.sql.
-- The job runner of the app (app/server/ai-jobs.ts) reads these columns every 10 minutes. The Projects edit dialog writes them.
-- - ai_titles: the session title job. 'missing' skips a session with a title from any source. 'all' also titles those sessions.
-- - ai_summaries: the session summary job. hook_analysis: the old hook analysis switch. The app keeps its value and reads it nowhere
--   (spec ai-feature-followups M3: an owner starts each hook analysis).
-- - ai_model_provider, ai_model: the model of the titles and summaries of the project. '' = the model of the AI feature.
-- - 'inherit' follows the '*' row. A '*' row with 'inherit' (a row from before this file) means the defaults of the app:
--   ai_titles 'missing', ai_summaries 'off' (AI_JOB_DEFAULTS in app/shared/ai-jobs.ts).
ALTER TABLE ai.projects
  ADD COLUMN IF NOT EXISTS ai_titles Enum8('inherit' = 0, 'off' = 1, 'missing' = 2, 'all' = 3) DEFAULT 'inherit',
  ADD COLUMN IF NOT EXISTS ai_summaries Enum8('inherit' = 0, 'off' = 1, 'on' = 2) DEFAULT 'inherit',
  ADD COLUMN IF NOT EXISTS ai_model_provider String DEFAULT '',
  ADD COLUMN IF NOT EXISTS ai_model String DEFAULT '',
  ADD COLUMN IF NOT EXISTS hook_analysis Enum8('inherit' = 0, 'off' = 1, 'on' = 2) DEFAULT 'inherit';

-- One row for each "Write summary" call. The app shows the newest row of each project. The reader and agent users have a row
-- filter on project (stack/clickhouse/users.d/idb.xml), so a hidden project shows no summary. Ask cannot write this table
-- (app/server/sql-guard.ts). The app server writes it as the agent user.
CREATE TABLE IF NOT EXISTS ai.project_summaries (
  project String, summary String, model String, created_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = MergeTree ORDER BY (project, created_at);
