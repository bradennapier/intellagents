"""History line types: the registry, its checks, and the one-time backfill of the parts of old lines (docs/specs/app-shots).

- `stack/history-types.tsv` records how the transcript treats each Claude Code and Codex line type.
- Each function takes `query(sql, params=None) -> str`: `scripts/stack.py` passes `stack.sql`, and the tests pass a fake or an HTTP function.
  Pass values only through `params` (`{name:Type}` in the SQL). Never format a value from the database into the SQL text.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = ROOT / 'stack/history-types.tsv'
HARNESSES = ('claude-code', 'codex')


class Handling:
    """The `handling` column of the registry."""
    PART = 'part'  # a transcript part shows the line (stack/sql/mv/parts.sql)
    OTHER = 'other'  # another table or query reads the line. The reason names it.
    SKIP = 'skip'  # not history: the reason says why


CUT = '(cut)'
"""The line type of a cut line (truncated = 1): the collector cut it at its size limit, so it is not valid JSON."""
NO_TYPE = '(none)'
"""The line type of a valid line with no `type` key. The registry does not name it, so it shows as unknown."""

TYPE_SQL = f"""multiIf(truncated = 1, '{CUT}', JSONExtractString(line, 'type') = '', '{NO_TYPE}', JSONExtractString(line, 'type'))"""
"""The registry line type of a raw line."""
SUBTYPE_SQL = """multiIf(truncated = 1, '',
  harness = 'claude-code' AND JSONExtractString(line, 'type') = 'attachment', JSONExtractString(line, 'attachment', 'type'),
  harness = 'claude-code' AND JSONExtractString(line, 'type') = 'system', JSONExtractString(line, 'subtype'),
  harness = 'codex', JSONExtractString(line, 'payload', 'type'), '')"""
"""The registry subtype of a raw line: the attachment type, the system subtype, or the Codex payload type."""


def history_types():
    """The registry rows, as dicts with harness, line_type, subtype, handling and reason. Lines that start with # are notes."""
    lines = [line for line in REGISTRY.read_text(encoding='utf-8').splitlines() if line and not line.startswith('#')]
    header = lines[0].split('\t')
    rows = [line.split('\t') for line in lines[1:]]
    for fields in rows:
        if len(fields) != len(header):
            raise ValueError(f'{REGISTRY.name}: a row needs {len(header)} tab-separated fields: {fields[:3]}')
    return [dict(zip(header, fields)) for fields in rows]


def registry_keys():
    return {(row['harness'], row['line_type'], row['subtype']) for row in history_types()}


def fixture_line(row, index):
    """One invented raw line (a JSONEachRow dict for a table like idb.raw_lines) of the type of one registry row.
    It holds the least content that the parts.sql branch of that type needs to make a part."""
    harness, line_type, subtype = row['harness'], row['line_type'], row['subtype']
    uid = f'00000000-0000-4000-8000-{index:012d}'
    text = 'Invented text for a history type check.'
    raw = None
    if line_type == CUT:
        obj, raw = None, '{"type":"user","message":{"role":"user","content":"Invented text that the collector cut'
    elif harness == 'claude-code':
        obj = {'type': line_type, 'uuid': uid}
        if line_type in ('user', 'assistant'):
            obj['message'] = {'role': line_type, 'content': text}
        elif line_type == 'attachment':
            attachment = {'type': subtype}
            if subtype.startswith('hook_'):
                attachment.update(hookEvent='Stop', hookName='Stop', command='/usr/bin/true', stdout=text, exitCode=0)
            elif subtype == 'poll_events':
                attachment['envelopes'] = [text]
            elif subtype == 'queued_command':
                attachment.update(prompt=text, commandMode='prompt', origin={'kind': 'human'})
            obj['attachment'] = attachment
        elif line_type == 'system':
            obj.update(subtype=subtype, content=text)
    else:
        payload = {'type': subtype} if subtype else {}
        if line_type == 'response_item' and subtype == 'message':
            payload.update(role='user', content=[{'type': 'input_text', 'text': text}])
        elif line_type == 'event_msg' and subtype == 'item_completed':
            payload['item'] = {'type': 'McpToolCall', 'server': 't3-code', 'id': f'call-{index}', 'tool': 'thread_read', 'arguments': {},
                               'status': 'completed', 'result': {'content': [{'type': 'text', 'text': text}]}}
        obj = {'type': line_type, 'payload': payload}
    return dict(ts='2026-11-20 10:00:00.000', host='fixture', harness=harness, profile='.claude' if harness == 'claude-code' else '.codex',
                file_key=f'history-{index}', offset=index, session_id='history-fixture', copied=0,
                truncated=1 if line_type == CUT else 0, line=raw if obj is None else json.dumps(obj))


def fixture_lines():
    """One invented raw line for each registry row, in registry order."""
    return [fixture_line(row, index) for index, row in enumerate(history_types())]


def check_parts(query):
    """Runs the parts.sql body over the fixture lines. Returns the registry rows whose result disagrees with their handling:
    a `part` row must make at least one part, and an `other` or `skip` row must make none.
    It needs one session for its temporary table: `query` must keep the session between calls."""
    rows = history_types()
    lines = fixture_lines()
    query('DROP TEMPORARY TABLE IF EXISTS history_fixture')
    query('CREATE TEMPORARY TABLE history_fixture AS idb.raw_lines ENGINE = Memory')
    query('INSERT INTO history_fixture FORMAT JSONEachRow\n' + '\n'.join(json.dumps(line) for line in lines))
    body = (ROOT / 'stack/sql/mv/parts.sql').read_text().replace('__SRC__', 'history_fixture')
    made = {json.loads(line)['file_key']: int(json.loads(line)['parts'])
            for line in query(f'SELECT file_key, count() AS parts FROM ({body}) GROUP BY file_key FORMAT JSONEachRow').splitlines() if line}
    query('DROP TEMPORARY TABLE IF EXISTS history_fixture')
    wrong = []
    for row, line in zip(rows, lines):
        parts = made.get(line['file_key'], 0)
        if (row['handling'] == Handling.PART) != (parts > 0):
            wrong.append({**row, 'parts': parts})
    return wrong


def unknown_types(query, days=None, limit_seconds=None):
    """The (harness, line_type, subtype, lines) groups of Claude Code and Codex raw lines that the registry does not name.
    - days: only lines whose `ts` is in the last N days. None reads all history.
    - limit_seconds: stop the read after N seconds and use the rows read so far (a warning may then miss a group). None sets no limit."""
    since = f'AND ts >= now() - INTERVAL {int(days)} DAY' if days else ''
    limit = f"SETTINGS max_execution_time = {int(limit_seconds)}, timeout_overflow_mode = 'break'" if limit_seconds else ''
    text = query(f"""SELECT harness, {TYPE_SQL} AS line_type, {SUBTYPE_SQL} AS subtype, count() AS lines
FROM idb.raw_lines WHERE harness IN ('claude-code', 'codex') {since}
GROUP BY harness, line_type, subtype ORDER BY lines DESC {limit} FORMAT JSONEachRow""")
    known = registry_keys()
    groups = [json.loads(line) for line in text.splitlines() if line]
    return [g for g in groups if (g['harness'], g['line_type'], g['subtype']) not in known]


def after_views(query, out=print):
    """The history steps of `migrate`, after its view loop (docs/specs/app-shots D5). Never raises: each step prints a note when it fails.
    - Warns about the line types of the last 7 days that the registry does not name, with a 10 s read limit.
    - Runs the one-time backfill (`backfill`)."""
    try:
        unknown = unknown_types(query, days=7, limit_seconds=10)
        if unknown:
            out('Line types with no decision in stack/history-types.tsv (last 7 days). Add a row for each one: '
                + ', '.join(f"{g['harness']} {g['line_type']} {g['subtype']} ({g['lines']} lines)".replace('  ', ' ') for g in unknown))
    except (SystemExit, Exception) as failure:  # noqa: BLE001 — a history check never stops migrate
        out(f'The check of new line types did not run: {str(failure)[:300]}')
    try:
        backfill(query, out=out)
    except (SystemExit, Exception) as failure:  # noqa: BLE001 — the next migrate tries again
        out(f'The history parts of stored lines are not filled yet. The next ./intellagents up tries again. {str(failure)[:300]}')


BACKFILL_STEP = 'history-parts-1'
"""The name of the one-time backfill in idb.backfills. A later change to the backfill types needs a new name, so it runs again."""
BACKFILL_TYPES = {
    ('claude-code', 'attachment'): ('queued_command', 'file', 'edited_text_file', 'opened_file_in_ide', 'compact_file_reference', 'nested_memory',
                                    'plan_mode', 'plan_mode_exit', 'plan_file_reference', 'diagnostics', 'task_status', 'skill_mention',
                                    'dynamic_skill', 'goal_status', 'unknown_command_fallback', 'ultra_effort_enter', 'ultra_effort_exit',
                                    'ultrathink_effort', 'auto_mode_exit'),
    ('claude-code', 'system'): ('local_command', 'away_summary', 'informational', 'api_error', 'model_refusal_fallback',
                                'model_refusal_no_fallback', 'scheduled_task_fire', 'agents_killed'),
    ('codex', 'compacted'): ('',),
    ('codex', 'event_msg'): ('thread_rolled_back', 'error'),
}
"""The line types of the 3 parts.sql blocks of docs/specs/app-shots: the lines that the one-time backfill reads."""


def backfill_filter():
    """A SQL condition on a raw line that keeps the lines of BACKFILL_TYPES. The names are constants of this file, not data."""
    quoted = lambda names: '(' + ', '.join(f"'{name}'" for name in names) + ')'
    a, s, e = BACKFILL_TYPES[('claude-code', 'attachment')], BACKFILL_TYPES[('claude-code', 'system')], BACKFILL_TYPES[('codex', 'event_msg')]
    return (f"((harness = 'claude-code' AND ((JSONExtractString(line, 'type') = 'attachment' AND JSONExtractString(line, 'attachment', 'type') IN {quoted(a)})"
            f" OR (JSONExtractString(line, 'type') = 'system' AND JSONExtractString(line, 'subtype') IN {quoted(s)})))"
            f" OR (harness = 'codex' AND (JSONExtractString(line, 'type') = 'compacted'"
            f" OR (JSONExtractString(line, 'type') = 'event_msg' AND JSONExtractString(line, 'payload', 'type') IN {quoted(e)}))))")


def view_body(name, source):
    return (ROOT / f'stack/sql/mv/{name}.sql').read_text().replace('__SRC__', source)


def view_columns(query, name):
    """The output columns of a view body, in order. INSERT ... SELECT matches columns by position, so the inserts name them."""
    return [line.split('\t')[0] for line in query(f'DESCRIBE TABLE ({view_body(name, "(SELECT * FROM idb.raw_lines LIMIT 0)")})').splitlines() if line]


def backfill_queries(parts_columns, media_columns, raw='idb.raw_lines', parts='idb.parts', media='idb.media'):
    """The statements of one backfill batch: the lines of BACKFILL_TYPES of one host ({host:String}) and one file bucket ({bucket:UInt8}).
    - A temporary table holds the batch lines once. The parts insert and the media insert read it.
    - The table is a MergeTree with 1 MiB granules, so the views read it in small blocks, as they read idb.raw_lines. A Memory table
      returned one block of 148 MiB for 140 Codex compacted lines, and the parts insert then needed more than 2.6 GiB (81 MiB now).
    - Each insert leaves out the keys that exist, so a second run adds no row. The key sets read only the sessions and lines of the batch.
    - The tests point raw, parts and media at temporary tables."""
    keys = "session_id IN (SELECT session_id FROM history_batch) AND (file_key, offset) IN (SELECT file_key, offset FROM history_batch)"
    pcols, mcols = ', '.join(parts_columns), ', '.join(media_columns)
    return [
        'DROP TEMPORARY TABLE IF EXISTS history_batch',
        'CREATE TEMPORARY TABLE history_batch AS idb.raw_lines ENGINE = MergeTree ORDER BY tuple() SETTINGS index_granularity_bytes = 1048576',
        f'INSERT INTO history_batch SELECT * FROM {raw} FINAL WHERE host = {{host:String}} AND cityHash64(file_key) % 32 = {{bucket:UInt8}} AND {backfill_filter()} SETTINGS max_threads = 4',
        f'INSERT INTO {parts} ({pcols}) SELECT {pcols} FROM ({view_body("parts", "history_batch")}) '
        f'WHERE (session_id, host, file_key, offset, part_index) NOT IN (SELECT session_id, host, file_key, offset, part_index FROM {parts} WHERE {keys})',
        f'INSERT INTO {media} ({mcols}) SELECT {mcols} FROM ({view_body("media", "history_batch")}) '
        f'WHERE (session_id, host, file_key, offset, part_index, item_index) NOT IN '
        f'(SELECT session_id, host, file_key, offset, part_index, item_index FROM {media} WHERE {keys})',
        'DROP TEMPORARY TABLE IF EXISTS history_batch',
    ]


def backfill_done(query):
    return query('SELECT count() FROM idb.backfills FINAL WHERE name = {name:String}', params={'name': BACKFILL_STEP}).strip() not in ('', '0')


def mark_backfill_done(query):
    query('INSERT INTO idb.backfills (name) VALUES ({name:String})', params={'name': BACKFILL_STEP})


def backfill(query, force=False, out=print):
    """Makes the parts and media rows of the BACKFILL_TYPES lines that an install stored before the 3 parts.sql blocks existed.
    - Runs once per install: the row BACKFILL_STEP in idb.backfills records that it finished. force runs it again.
    - Works in batches by host and 32 file buckets, as `stack.py rebuild` does. Each batch is one call of `query` (one session).
    - An error stops it with no marker, so the next run starts again. The inserts leave out the keys that exist."""
    if not force and backfill_done(query):
        return False
    statements = backfill_queries(view_columns(query, 'parts'), view_columns(query, 'media'))
    hosts = [line for line in query("SELECT DISTINCT host FROM idb.raw_lines WHERE harness IN ('claude-code', 'codex') ORDER BY host").splitlines() if line]
    for host in hosts:
        for bucket in range(32):
            query(';\n'.join(statements), params={'host': host, 'bucket': bucket})
        out(f'History parts: filled the stored lines of {host}.')
    mark_backfill_done(query)
    return True
