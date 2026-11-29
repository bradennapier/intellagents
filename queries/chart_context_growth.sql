-- @title Chart: context growth of the largest sessions
-- @description The context of each model request in the 10 top-level sessions with the most cache reads in the time range.
-- Detail: context = uncached input + cache writes + cache reads. n is the request number in the range. A session keeps at most 900 rows: the smallest and the largest context of each of 450 request ranges. The filters choose the sessions. The rows are all requests of those sessions in the range, of every model. For the Charts page.
-- @hidden
SELECT session_id, n, toString(ts) AS ts, context, cache_read
FROM (
  SELECT session_id, n, ts, context, cache_read,
    intDiv(n - 1, toUInt64(ceil(requests / 450))) AS bucket,
    argMax(n, context) OVER (PARTITION BY session_id, bucket) AS top_n,
    argMin(n, context) OVER (PARTITION BY session_id, bucket) AS bottom_n
  FROM (
    SELECT session_id, ts, input_tokens + cache_write_tokens + cache_read_tokens AS context, cache_read_tokens AS cache_read,
      row_number() OVER (PARTITION BY session_id ORDER BY ts, request_uid) AS n,
      count() OVER (PARTITION BY session_id) AS requests
    FROM idb.usage_unique
    WHERE session_id IN (
      SELECT session_id FROM idb.usage_unique
      WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
        AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
        AND ({host:String} = '' OR host = {host:String})
        AND ({harness:String} = '' OR harness = {harness:String})
        AND ({client:String} = '' OR client = {client:String})
        AND ({model:String} = '' OR model = {model:String})
        AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
        AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
        AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
        AND session_id = root_session_id
      GROUP BY session_id
      ORDER BY sum(cache_read_tokens) DESC, session_id
      LIMIT 10
    )
      AND ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
  )
)
WHERE n = top_n OR n = bottom_n
ORDER BY session_id, n
