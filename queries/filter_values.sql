-- @title Filter values
-- @description The values that the filters offer, with the number of transcript parts for each value.
-- Detail: The values that the filter bar offers, with the number of parts for each, in the time range.
-- @hidden
SELECT dim, value, count() AS parts
FROM (
  SELECT kv.1 AS dim, kv.2 AS value
  FROM idb.parts
  ARRAY JOIN arrayConcat(
    [('project', if(project = '', '(none)', toString(project))), ('host', toString(host)), ('harness', toString(harness)),
     ('client', toString(client)), ('model', toString(model))],
    arrayMap(t -> ('ticket', t), idb_project_tickets(project, tickets)),
    arrayMap(r -> ('pr', r), pr_refs)) AS kv
  WHERE ts >= toDateTime64({from:DateTime}, 3, 'UTC') AND ts < toDateTime64({to:DateTime}, 3, 'UTC')
)
WHERE value != ''
GROUP BY dim, value
ORDER BY dim, parts DESC
