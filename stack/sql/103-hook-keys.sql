-- The hook key (spec ai-feature-followups M3). Idempotent. migrate applies it after 102-ai-calls.sql.
-- One key for each hook that does the same work: the agent, the event, the handler type, the command, each field of the handler except `if`, and the script.
-- - The matcher and the `if` rule are not in the key. One script under 3 matchers or in 2 plugin copies has 1 key and 1 analysis.
-- - Any other handler field (args, url, header names, prompt, model, timeout), a new script content or a new script status makes a new key.
--   So one analysis never covers a hook that does other work.
-- - The handler fields are sorted by name and the key hashes one JSON array, so 2 different field lists never give the same text.
-- - Each caller passes the columns of idb.hooks: queries/hook_inventory.sql and HOOK_KEY_SQL in app/server/hooks.ts.
CREATE OR REPLACE FUNCTION idb_hook_key AS (agent, event, handler_type, command, handler, script_status, script_sha256) ->
  lower(hex(SHA256(toJSONString(tuple(
    toString(agent), toString(event), toString(handler_type), command,
    arraySort(arrayFilter(field -> field.1 != 'if', JSONExtractKeysAndValuesRaw(handler))),
    toString(script_status), script_sha256
  )))));
