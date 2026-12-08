-- The hook key (spec ai-feature-followups M3). Idempotent. migrate applies it after 102-ai-calls.sql.
-- One key for each hook that runs the same thing: the agent, the event, the command, the args of the handler and the script content.
-- - The matcher and the `if` rule are not in the key. One script under 3 matchers or in 2 plugin copies has 1 key and 1 analysis.
-- - A new script content (script_sha256) or a new script status makes a new key.
-- - Each caller passes JSONExtractRaw(handler, 'args') as args: queries/hook_inventory.sql and app/server/hooks.ts.
CREATE OR REPLACE FUNCTION idb_hook_key AS (agent, event, command, args, script_status, script_sha256) ->
  lower(hex(SHA256(arrayStringConcat([agent, event, command, args, script_status, script_sha256], char(0)))));
