-- @title Session titles
-- @description The title of each listed session.
-- Detail: Uses the application title when available. Otherwise uses the first useful prompt of each listed top-level session (idb_useful_prompt: text that a person wrote, not markup, skill text or other harness text). Without one, uses the first prompt.
-- @param ids | Root session IDs, separated by commas
-- @hidden
WITH requested AS (SELECT arrayJoin(splitByChar(',', {ids:String})) AS session_id),
meta AS (
  SELECT session_id, meta_title FROM idb.session_meta_preferred
  WHERE session_id IN requested AND meta_title != ''
)
SELECT session_id, prompt_title, title FROM (
  SELECT session_id, '' AS prompt_title, meta_title AS title FROM meta
  UNION ALL
  SELECT root_session_id AS session_id,
    argMinIf(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts, idb_useful_prompt(text)) AS prompt_title,
    if(prompt_title != '', prompt_title, argMin(leftUTF8(trim(replaceRegexpAll(text, '\\s+', ' ')), 160), ts)) AS title
  FROM idb.parts
  WHERE session_id IN requested AND session_id NOT IN (SELECT session_id FROM meta)
    AND session_id = root_session_id AND role = 'user' AND part_type = 'text'
  GROUP BY root_session_id
)
