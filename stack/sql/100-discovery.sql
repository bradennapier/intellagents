-- Discovery and the ingest choice (spec settings-onboarding M4). Idempotent. migrate applies it after 098-hidden-projects.sql.
-- No row of this file holds transcript text.

-- One row for each computer, harness and session folder: the totals of all its transcript files (bin/idb discover).
-- - Each new row replaces the totals of its key, so the collector sends totals over all files, not only the new ones.
-- - files = 0: the folder has no transcript file now.
-- - The row filters of reader and agent remove the rows of a hidden project (users.d/idb.xml).
CREATE TABLE IF NOT EXISTS idb.discovered (
  host LowCardinality(String), harness LowCardinality(String), cwd String, repo LowCardinality(String),
  files UInt32, bytes UInt64, first_ts DateTime64(3, 'UTC'), last_ts DateTime64(3, 'UTC'), scanned_at DateTime64(3, 'UTC')
) ENGINE = ReplacingMergeTree(scanned_at) ORDER BY (host, harness, cwd);

-- The progress of the discovery scan of each computer. done_at = 0: the scan runs. The newest row of a host wins.
CREATE TABLE IF NOT EXISTS idb.discovery_scans (
  host LowCardinality(String), started_at DateTime64(3, 'UTC'), done_at DateTime64(3, 'UTC'), files_total UInt32, files_seen UInt32,
  updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY host;

-- The ingest choice of a project. inherit follows the '*' row: "Ingest all discovered projects and sessions".
-- The '*' row is always on or off, never inherit (app/shared/contract.ts defaultsSettingsInputSchema).
ALTER TABLE ai.projects ADD COLUMN IF NOT EXISTS ingest Enum8('inherit' = 0, 'on' = 1, 'off' = 2) DEFAULT 'inherit';

-- The one-time default of the '*' row. The first migrate with this file decides it, and the marker in idb.backfills keeps a later
-- migrate (each up and each update) from a change. The marker name holds the result, because idb.backfills has no value column.
-- - An install with stored lines keeps "ingest all": '*' becomes on, marker ingest-default-existing.
-- - A new install discovers only: '*' becomes off, marker ingest-default-new. The app then opens the setup dialog for the owner.
-- SELECT * REPLACE keeps each other column of the row, also the columns of a later file.
INSERT INTO ai.projects
SELECT * REPLACE (if((SELECT count() FROM idb.raw_lines) > 0, 'on', 'off') AS ingest,
                  greatest(now64(3), updated_at + toIntervalMillisecond(1)) AS updated_at)
FROM ai.projects FINAL
WHERE project = '*' AND (SELECT count() FROM idb.backfills WHERE name IN ('ingest-default-existing', 'ingest-default-new')) = 0;

INSERT INTO idb.backfills (name)
SELECT if(ingest = 'on', 'ingest-default-existing', 'ingest-default-new') FROM ai.projects FINAL
WHERE project = '*' AND (SELECT count() FROM idb.backfills WHERE name IN ('ingest-default-existing', 'ingest-default-new')) = 0;

-- The ingest rule of each discovered folder of one computer, for the ingest user (users.d/idb.xml). Call it as
-- idb.ingest_rules(host = 'laptop'). bin/idb reads it after it sends the discovery rows of a sweep.
-- - SQL SECURITY DEFINER runs the body as default, so ingest reads folders and rules only. reader and agent may not read it: it
--   shows the folders of hidden projects.
-- - project comes from idb_project_of, the rule of every other table, so the collector has no copy of it.
-- - ingest: the own on or off of the project, else the '*' row. A missing '*' row gives off.
-- - One more row, with cwd and project '*', holds the rule of the '*' row. bin/idb applies it to a hook folder with no discovered
--   folder above it (IngestRules.hook_folder_on).
CREATE OR REPLACE VIEW idb.ingest_rules DEFINER = default SQL SECURITY DEFINER AS
WITH (SELECT CAST((groupArray(project), groupArray(toString(ingest))), 'Map(String, String)')
      FROM ai.projects FINAL WHERE deleted = 0 AND ingest != 'inherit') AS rules
SELECT folder_host AS host, cwd, folder_repo AS repo, project,
  if(project != '*' AND mapContains(rules, project), rules[project], if(rules['*'] = 'on', 'on', 'off')) AS ingest
FROM (
  SELECT toString(host) AS folder_host, cwd, toString(argMax(repo, scanned_at)) AS folder_repo, idb_project_of(folder_repo, cwd) AS project
  FROM idb.discovered FINAL WHERE host = {host:String} GROUP BY host, cwd
  UNION ALL
  SELECT {host:String}, '*', '', '*'
);
