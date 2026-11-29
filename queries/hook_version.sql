-- @title Hook script
-- @description The stored script of one hook version (spec hook-inventory).
-- Detail: The row of idb.hooks for version (64 hex characters): the script status, size, SHA-256 and text. The collector keeps text only for a script of at most 128 KiB with the status stored. The Hooks tab reads it when a viewer opens the script of a hook. Before stack/sql/099-hooks.sql exists, @optional makes the explorer answer no rows with missingTables.
-- @param version | Hook version ID (idb.hooks.version_id)
-- @optional idb.hooks
-- @hidden
SELECT version_id, script_status, script_bytes, script_sha256, script_text FROM idb.hooks FINAL
WHERE version_id = {version:String}
