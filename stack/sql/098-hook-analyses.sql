-- Hook analyses and the hook analysis setting (spec hook-inventory). Idempotent. migrate applies it after 093-ai.sql (the ai database).
-- The app server writes both tables as the `agent` user (app/server/hooks.ts). Read with FINAL and deleted = 0, like the other ai.* tables.
-- - ai.hook_analyses: one model analysis per hook version (idb.hooks.version_id). status: done or failed (app/shared/hook-analysis.ts).
-- - ai.hook_settings: install-wide hook settings. setting send_script_text: enabled = 1 sends the stored script text to the model in an analysis
--   that the owner account starts (app/server/account.ts isInstallOwner). Only the owner account can change it. No row means off.
CREATE TABLE IF NOT EXISTS ai.hook_analyses (
  version_id String, status LowCardinality(String), model String, sent_script UInt8,
  executes String, effect String, purpose String, unexpected UInt8, unexpected_reason String, unused UInt8, unused_reason String,
  error String, deleted UInt8 DEFAULT 0,
  created_at DateTime64(3, 'UTC') DEFAULT now64(3), updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY version_id;

CREATE TABLE IF NOT EXISTS ai.hook_settings (
  setting String, enabled UInt8, updated_at DateTime64(3, 'UTC') DEFAULT now64(3)
) ENGINE = ReplacingMergeTree(updated_at) ORDER BY setting;
