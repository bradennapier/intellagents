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
    OTHER = 'other'  # another table or query reads the line; the reason names it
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
    return [dict(zip(header, line.split('\t'))) for line in lines[1:]]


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
    - Warns about the line types of the last 7 days that the registry does not name, with a 10 s read limit."""
    try:
        unknown = unknown_types(query, days=7, limit_seconds=10)
        if unknown:
            out('Line types with no decision in stack/history-types.tsv (last 7 days). Add a row for each one: '
                + ', '.join(f"{g['harness']} {g['line_type']} {g['subtype']} ({g['lines']} lines)".replace('  ', ' ') for g in unknown))
    except (SystemExit, Exception) as failure:  # noqa: BLE001 — a history check never stops migrate
        out(f'The check of new line types did not run: {str(failure)[:300]}')
