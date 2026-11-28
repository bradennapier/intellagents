-- @title Full text of one part
-- @description The full text of one transcript part that the transcript shows shortened.
-- Detail: The whole text and tool input of one part, for parts that session_transcript.sql cuts (text and results past 4,000 characters, tool input past 20,000).
-- @param node | Session node ID
-- @param part | Part UID
-- @hidden
SELECT text, tool_input
FROM idb.parts FINAL
WHERE session_id = {node:String} AND part_uid = {part:String}
