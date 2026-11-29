-- @title Chart: idle time before a request
-- @description Model requests per agent and per bucket of idle time since the previous request of the same session, with the input that came from the cache.
-- Detail: Bucket k = floor(10 * log10(idle seconds)), labelled gap_s = round(10 ^ (k / 10)); idle times under 1 s count as 1 s. The first request of a session in the range has no idle time and is left out. With a model filter, the idle time is the time since the previous request of that model. Tokens come as parts: input_uncached, cache_write, cache_read, and input_total = all three. For the Charts page.
-- @hidden
SELECT harness, toUInt32(round(pow(10, k / 10))) AS gap_s, count() AS requests, sum(cache_read_tokens) AS cache_read,
  sum(input_tokens + cache_write_tokens + cache_read_tokens) AS input_total, sum(input_tokens) AS input_uncached, sum(cache_write_tokens) AS cache_write
FROM (
  SELECT harness, input_tokens, cache_write_tokens, cache_read_tokens,
    toInt32(floor(10 * log10(greatest(1, dateDiff('millisecond', previous, ts) / 1000)))) AS k
  FROM (
    SELECT toString(harness) AS harness, ts, input_tokens, cache_write_tokens, cache_read_tokens,
      lagInFrame(ts, 1, toDateTime64(0, 3, 'UTC')) OVER (PARTITION BY session_id ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS previous
    FROM idb.usage_unique
    WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
      AND ({project:String} = '' OR project = if({project:String} = '(none)', '', {project:String}))
      AND ({host:String} = '' OR host = {host:String})
      AND ({harness:String} = '' OR harness = {harness:String})
      AND ({client:String} = '' OR client = {client:String})
      AND ({model:String} = '' OR model = {model:String})
      AND ({ticket:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(tickets, {ticket:String}) AND notEmpty(idb_project_tickets(project, [{ticket:String}]))))
      AND ({pr:String} = '' OR root_session_id IN (SELECT root_session_id FROM idb.parts WHERE has(pr_refs, {pr:String})))
      AND ({origin:String} = '' OR root_session_id IN (SELECT session_id FROM idb.sessions WHERE session_id = root_session_id AND origin = {origin:String}))
  )
  WHERE previous > toDateTime64(0, 3, 'UTC')
)
GROUP BY harness, gap_s
ORDER BY harness, gap_s
