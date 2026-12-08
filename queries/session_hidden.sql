-- @title Hidden session check
-- @description 1 when a session belongs to a hidden project, else 0.
-- Detail: The session page reads it when the session has no rows. The row filters of hidden projects remove every row of such a session (spec settings-onboarding M3). idb.hidden_sessions (stack/sql/098-hidden-projects.sql) gives the session IDs of hidden projects also to a filtered user. Before that file exists, @optional makes the explorer answer no rows with missingTables.
-- @param session | Session ID
-- @optional idb.hidden_sessions
-- @hidden
SELECT toUInt8(count() > 0) AS hidden
FROM idb.hidden_sessions
WHERE session_id = {session:String}
