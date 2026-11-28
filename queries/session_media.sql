-- @title Session media
-- @description The image parts, the prompts with attachments and the image and PDF reads of the nodes of one session, for the session Media view.
-- Detail: One row per image part (part_type image), per user prompt that names attachments (a T3 Code <t3_context> envelope, an [Attached …] line, or a Claude Code [Image: source: …] note), and per tool result of a Read or view_image call whose path is a PNG, JPEG, GIF, WebP or PDF file (part_type tool_result, with tool_name, path and the pages argument of a PDF read, for example 7-12), for each node in nodes (comma-separated session_id values: the page passes the transcript nodes of its tree and its Workflow run IDs). A Workflow run ID (wf_…) adds the agents of that run (idb.links kind workflow_agent): their rows carry run (the run ID) and agent_label (the label of the run journal's started record, else the agent description). Rows of other nodes have run and agent_label empty. A Workflow agent gives its image parts and reads only: its prompt is the task text of a workflow script, which can quote attachment markup that is not an attachment (and reading those long texts tripled the bytes read). text is the prompt text, cut to 8,000 characters, and empty for the other rows. A failed read (is_error) is left out. explorer/lib/media.mjs serves the bytes of each part from its stored line. No FINAL: LIMIT 1 BY part_uid and GROUP BY tool_call_id keep one row per part. max_threads = 2 keeps the memory low: about 40 MiB and 475 MiB read for a tree of 27 nodes with Workflow runs, and 70 MiB and 700 MiB read for a tree of 215 nodes, each in under 1 s. session_media_index.sql adds the images of other tool results and the stored attachments after stack/sql/099-media.sql.
-- @param nodes | Session node IDs and Workflow run IDs, comma-separated
-- @hidden
WITH
  splitByChar(',', {nodes:String}) AS given,
  agents AS (
    SELECT l.child_id AS node, l.run AS run, if(j.label != '', j.label, d.description) AS agent_label
    FROM (
      SELECT child_id, any(parent_id) AS run FROM idb.links
      WHERE kind = 'workflow_agent' AND parent_id IN (SELECT arrayJoin(given)) AND startsWith(parent_id, 'wf_')
      GROUP BY child_id
    ) AS l
    LEFT JOIN (
      SELECT agent_id, anyIf(label, event_type = 'started') AS label FROM idb.workflow_events
      WHERE workflow_id IN (SELECT arrayJoin(given)) AND agent_id != '' GROUP BY agent_id
    ) AS j ON j.agent_id = l.child_id
    LEFT JOIN (
      SELECT session_id, any(agent_description) AS description FROM idb.agents
      WHERE session_id IN (SELECT child_id FROM idb.links WHERE kind = 'workflow_agent' AND parent_id IN (SELECT arrayJoin(given)))
      GROUP BY session_id
    ) AS d ON d.session_id = l.child_id
  ),
  scope AS (
    SELECT arrayJoin(given) AS node
    UNION ALL
    SELECT node FROM agents
  )
SELECT m.node AS node, m.part_uid AS part_uid, m.ts AS ts, m.part_type AS part_type, m.text AS text, m.tool_name AS tool_name, m.path AS path,
  m.pages AS pages, a.run AS run, a.agent_label AS agent_label
FROM (
  SELECT session_id AS node, part_uid, ts, part_type, if(part_type = 'image', '', leftUTF8(text, 8000)) AS text, '' AS tool_name, '' AS path,
    '' AS pages
  FROM idb.parts
  PREWHERE role = 'user' AND part_type IN ('image', 'text') AND (part_type = 'image' OR session_id IN (SELECT arrayJoin(given)))
  WHERE session_id IN (SELECT node FROM scope)
    AND (part_type = 'image' OR position(text, '<t3_context') > 0 OR position(text, '[Attached ') > 0 OR startsWith(text, '[Image: source:'))
  LIMIT 1 BY part_uid
  UNION ALL
  SELECT r.node, r.result_uid, r.result_ts, 'tool_result', '', c.call_tool, c.call_path, c.call_pages
  FROM (
    SELECT session_id AS node, tool_call_id, any(tool_name) AS call_tool,
      any(if(JSONHas(tool_input, 'file_path'), JSONExtractString(tool_input, 'file_path'), JSONExtractString(tool_input, 'path'))) AS call_path,
      any(JSONExtractString(tool_input, 'pages')) AS call_pages
    FROM idb.parts
    PREWHERE part_type = 'tool_call' AND tool_name IN ('Read', 'view_image')
    WHERE session_id IN (SELECT node FROM scope) AND tool_call_id != ''
    GROUP BY node, tool_call_id
    HAVING match(lower(call_path), '\\.(png|jpe?g|gif|webp|pdf)$')
  ) AS c
  INNER JOIN (
    SELECT session_id AS node, tool_call_id, argMin(part_uid, ts) AS result_uid, min(ts) AS result_ts, max(is_error) AS failed
    FROM idb.parts
    PREWHERE part_type = 'tool_result'
    WHERE session_id IN (SELECT node FROM scope) AND tool_call_id != ''
    GROUP BY node, tool_call_id
  ) AS r ON r.node = c.node AND r.tool_call_id = c.tool_call_id
  WHERE r.failed = 0
) AS m
LEFT JOIN agents AS a ON a.node = m.node
ORDER BY ts, node, part_uid
SETTINGS max_threads = 2
