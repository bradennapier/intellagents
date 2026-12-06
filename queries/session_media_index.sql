-- @title Session media index
-- @description Every image and document item of the nodes of one session, and the attachments that the capture client stored.
-- Detail: Rows of idb.media (one per image or document item of a stored line, including the images of tool results such as a Read of a screenshot) and idb.attachments (T3 Code attachments, the files of Claude Code [Image: source: …] notes, and the images of a line that the client cut), for each node in nodes (comma-separated session_id values and Workflow run IDs). A Workflow run ID (wf_…) adds the agents of that run, and their rows carry run and agent_label as in session_media.sql. kind is image or document for a part item, and the media type family for an attachment. An Antigravity tool result file (source antigravity-media or antigravity-output) has the part_uid of its result part. source is part or attachment. For a part, part_uid and item_index address the bytes (explorer/lib/media.mjs). For an attachment, sha256 addresses the blob, and status is stored, missing, too_large or unreadable. Before stack/sql/099-media.sql exists, ClickHouse refuses the query (UNKNOWN_TABLE): @optional makes the explorer answer no rows with missingTables instead, and the reader uses session_media.sql alone.
-- @param nodes | Session node IDs and Workflow run IDs, comma-separated
-- @optional idb.media idb.attachments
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
SELECT m.*, a.run AS run, a.agent_label AS agent_label FROM (
  SELECT 'part' AS source, session_id AS node, part_uid, item_index, ts, role, tool_call_id, kind, mime, bytes, name,
    '' AS source_kind, '' AS source_key, '' AS sha256, 'stored' AS status
  FROM idb.media
  WHERE session_id IN (SELECT node FROM scope)
  LIMIT 1 BY session_id, part_uid, item_index
  UNION ALL
  SELECT 'attachment', session_id,
    -- An Antigravity tool result file (bin/idb antigravity_media) belongs to its result part: the part_uid form of stack/sql/mv/parts.sql.
    if(source IN ('antigravity-media', 'antigravity-output'), concat(file_key, ':', toString(offset), ':0'), ''),
    toUInt32(0), ts, if(source IN ('antigravity-media', 'antigravity-output'), 'tool', 'user'), '',
    if(startsWith(mime, 'image/'), 'image', 'document'), mime, size, name,
    source, source_key, sha256, status
  FROM idb.attachments FINAL
  WHERE session_id IN (SELECT node FROM scope)
) AS m
LEFT JOIN agents AS a ON a.node = m.node
ORDER BY ts, node, part_uid, item_index
