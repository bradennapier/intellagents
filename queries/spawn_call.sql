-- @title Spawning call
-- @description The tool call that started a subagent, in its parent session.
-- Detail: The tool call that started a node, in its parent node (spec unified-explorer U15): its part_uid for the reader's ?part= link, its tool name, its time (call_ts) and the first 4,000 characters of its input, for the lineage line's "Started by" link and card. No row when the parent has no such call (a T3 Code delegation, or a parent that is not stored).
-- @param node | Parent node ID
-- @param call | Tool call ID
-- @hidden
SELECT argMin(part_uid, ts) AS part_uid, argMin(tool_name, ts) AS tool_name, min(ts) AS call_ts, argMin(leftUTF8(tool_input, 4000), ts) AS tool_input
FROM idb.parts
WHERE session_id = {node:String} AND part_type = 'tool_call' AND tool_call_id = {call:String}
HAVING count() > 0
