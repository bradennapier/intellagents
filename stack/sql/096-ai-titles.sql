-- AI titles override application titles, including sessions without application metadata.
CREATE OR REPLACE VIEW idb.session_meta_preferred AS
SELECT session_id,
  argMaxIf(title, (source = 'ai', source = 't3-code', updated_at, title), trimBoth(title) != '') AS meta_title,
  argMaxIf(source, (source = 'ai', source = 't3-code', updated_at, title), trimBoth(title) != '') AS meta_title_source,
  max(worktree) AS meta_worktree,
  max(branch) AS meta_branch
FROM (
  SELECT session_id,
    argMaxIf(input_title, (input_source = 't3-code', input_updated_at), trimBoth(input_title) != '') AS title,
    argMaxIf(input_source, (input_source = 't3-code', input_updated_at), trimBoth(input_title) != '') AS source,
    argMaxIf(input_updated_at, (input_source = 't3-code', input_updated_at), trimBoth(input_title) != '') AS updated_at,
    argMaxIf(input_worktree, (input_source = 't3-code', input_updated_at), input_worktree != '') AS worktree,
    argMaxIf(input_branch, (input_source = 't3-code', input_updated_at), input_branch != '') AS branch
  FROM (SELECT session_id, title AS input_title, source AS input_source, updated_at AS input_updated_at, worktree AS input_worktree, branch AS input_branch
    FROM idb.session_meta FINAL) GROUP BY session_id
  UNION ALL
  SELECT session_id, title, 'ai' AS source, updated_at, '' AS worktree, '' AS branch
  FROM ai.notes FINAL WHERE kind = 'title' AND deleted = 0 AND session_id != '' AND trimBoth(title) != ''
) GROUP BY session_id;
