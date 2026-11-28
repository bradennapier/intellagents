-- Dashboards (spec combined-explorer WS5, app/shared/dashboard.ts). The agent user writes, the reader reads. Times are UTC.

-- One row per saved version. A save inserts one row with the whole validated spec, so a save is atomic.
-- The dashboard is its newest version: ORDER BY dashboard_id, version DESC LIMIT 1 BY dashboard_id.
-- A delete is a newer version with deleted = 1. A restore copies an older spec into a newer version.
-- The server takes a file lock per dashboard before it reads the newest version and inserts the next one (app/server/dashboards.ts).
-- ReplacingMergeTree only removes a repeated insert of the same (dashboard_id, version).
CREATE TABLE IF NOT EXISTS ai.dashboard_versions (
  dashboard_id String,
  version UInt32,
  scope LowCardinality(String),
  owner String,
  owner_name String,
  author String,
  author_name String,
  action LowCardinality(String),
  note String,
  title String,
  spec String,
  thread_id String,
  deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(created_at) ORDER BY (dashboard_id, version);

-- The dashboards that one account pins to the rail. A removal writes pinned = 0. Read with FINAL.
CREATE TABLE IF NOT EXISTS ai.dashboard_pins (
  account String,
  dashboard_id String,
  pinned UInt8,
  updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY (account, dashboard_id);

-- One account's own state of one dashboard: the last variable values and the open or closed groups (JSON). Read with FINAL.
CREATE TABLE IF NOT EXISTS ai.dashboard_prefs (
  account String,
  dashboard_id String,
  prefs String,
  updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY (account, dashboard_id);
