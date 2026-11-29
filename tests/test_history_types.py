"""The history type registry (stack/history-types.tsv) and its checks in scripts/history.py (docs/specs/app-shots).

- The registry tests need nothing.
- The parts tests need a test ClickHouse: set IDB_TEST_CLICKHOUSE_URL, for example http://127.0.0.1:<IDB_DB_PORT>/?user=agent&password=<IDB_AGENT_PASSWORD>
  of a test install (the agent user can make temporary tables).
- test_install_has_no_unknown_type reads the line types of the local install, as the app tests find it: INTELLIGENTS_ENV_FILE, else the
  repository .env. It reads type names and counts only, and skips when no install is set or the install does not answer.
"""
import importlib.util
import json
import os
from pathlib import Path
import unittest
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('history', ROOT / 'scripts/history.py')
assert spec and spec.loader
history = importlib.util.module_from_spec(spec)
spec.loader.exec_module(history)

ENDPOINT = os.environ.get('IDB_TEST_CLICKHOUSE_URL')


def http_query(endpoint: str, session=None, timeout=60):
    """A `query(sql, params=None)` function over the ClickHouse HTTP interface. A session keeps temporary tables between calls."""
    def query(sql, params=None):
        parts = urlsplit(endpoint)
        extra = {**({'session_id': session, 'session_timeout': 60} if session else {}),
                 **{f'param_{key}': value for key, value in (params or {}).items()}}
        url = urlunsplit(parts._replace(query='&'.join(filter(None, (parts.query, urlencode(extra))))))
        with urlopen(Request(url, data=sql.encode()), timeout=timeout) as response:
            return response.read().decode()
    return query


def install_endpoint():
    """The reader URL of the local install, or None: INTELLIGENTS_ENV_FILE, else the repository .env (app/server/global-setup.ts)."""
    path = Path(os.environ.get('INTELLIGENTS_ENV_FILE') or ROOT / '.env')
    try:
        values = dict(line.split('=', 1) for line in path.read_text().splitlines() if '=' in line and not line.lstrip().startswith('#'))
    except OSError:
        return None
    port, password = values.get('IDB_DB_PORT', '').strip(), values.get('IDB_READER_PASSWORD', '').strip()
    if not port or not password:
        return None
    return f'http://127.0.0.1:{port}/?' + urlencode({'user': 'reader', 'password': password})


class Registry(unittest.TestCase):
    def test_registry_rows_are_complete(self):
        rows = history.history_types()
        self.assertGreater(len(rows), 100)
        handlings = {history.Handling.PART, history.Handling.OTHER, history.Handling.SKIP}
        seen = set()
        for row in rows:
            key = (row['harness'], row['line_type'], row['subtype'])
            self.assertEqual(set(row), {'harness', 'line_type', 'subtype', 'handling', 'reason'}, key)
            self.assertIn(row['harness'], history.HARNESSES, key)
            self.assertIn(row['handling'], handlings, key)
            self.assertGreater(len(row['reason']), 10, key)
            self.assertNotIn(key, seen, 'duplicate row')
            seen.add(key)

    def test_fixture_lines_match_their_rows(self):
        for row, line in zip(history.history_types(), history.fixture_lines()):
            key = (row['harness'], row['line_type'], row['subtype'])
            self.assertEqual(line['harness'], row['harness'], key)
            if row['line_type'] == history.CUT:
                self.assertEqual(line['truncated'], 1, key)
                with self.assertRaises(ValueError):
                    json.loads(line['line'])
                continue
            obj = json.loads(line['line'])
            self.assertEqual(obj['type'], row['line_type'], key)
            subtype = (obj.get('attachment', {}).get('type') if obj['type'] == 'attachment' else obj.get('subtype') if obj['type'] == 'system' else '') \
                if row['harness'] == 'claude-code' else obj.get('payload', {}).get('type', '')
            self.assertEqual(subtype or '', row['subtype'], key)


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class PartsFollowTheRegistry(unittest.TestCase):
    def test_parts_follow_the_registry(self):
        wrong = history.check_parts(http_query(str(ENDPOINT), 'idb-history-test-' + uuid4().hex))
        self.assertEqual(wrong, [], 'parts.sql and stack/history-types.tsv disagree:\n' + '\n'.join(
            f"{w['harness']} {w['line_type']} {w['subtype']}: registry {w['handling']}, parts {w['parts']}" for w in wrong))


class InstallHasNoUnknownType(unittest.TestCase):
    def test_install_has_no_unknown_type(self):
        endpoint = install_endpoint()
        if not endpoint:
            self.skipTest('No local install: set INTELLIGENTS_ENV_FILE or write the repository .env')
        query = http_query(endpoint, timeout=120)
        try:
            query('SELECT 1')
        except HTTPError:
            raise  # the install answers but refuses the query (for example a stale password): a failure, not a skip
        except (URLError, OSError) as failure:
            self.skipTest(f'The local install does not answer: {failure}')
        unknown = history.unknown_types(query)
        self.assertEqual(unknown, [], 'Line types with no decision in stack/history-types.tsv. Add a row for each one:\n' + '\n'.join(
            f"{g['harness']}\t{g['line_type']}\t{g['subtype']}\t({g['lines']} lines)" for g in unknown))


PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'


def raw_row(index, obj, harness='claude-code', copied=0):
    return dict(ts='2026-11-20 10:00:00.000', host='fixture', harness=harness, profile='.claude' if harness == 'claude-code' else '.codex',
                file_key=f'line-{index}', offset=index, session_id='history-test', copied=copied, truncated=0,
                line=json.dumps(obj, separators=(',', ':')))  # compact, as Claude Code writes it: media.sql looks for '"type":"image"'


def attachment_line(uid, attachment, **extra):
    return {'type': 'attachment', **({'uuid': uid} if uid else {}), 'attachment': attachment, **extra}


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class HistoryParts(unittest.TestCase):
    """The exact output of the new parts.sql and media.sql blocks for invented lines (characterization, docs/specs/app-shots M2)."""

    def run_body(self, view, rows):
        query = http_query(str(ENDPOINT), 'idb-history-parts-' + uuid4().hex)
        query('CREATE TEMPORARY TABLE history_lines AS idb.raw_lines ENGINE = Memory')
        query('INSERT INTO history_lines FORMAT JSONEachRow\n' + '\n'.join(json.dumps(row) for row in rows))
        body = (ROOT / f'stack/sql/mv/{view}.sql').read_text().replace('__SRC__', 'history_lines')
        order = 'offset, part_index' + (', item_index' if view == 'media' else '')
        return [json.loads(line) for line in query(f'SELECT * FROM ({body}) ORDER BY {order} FORMAT JSONEachRow').splitlines() if line]

    def test_mid_turn_messages(self):
        image = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG_B64}}
        q = lambda prompt, **a: {'type': 'queued_command', 'prompt': prompt, **a}
        rows = [raw_row(0, attachment_line('u-0', q('Check the build.', origin={'kind': 'human'}, commandMode='prompt'))),
                raw_row(1, attachment_line('u-1', q(' \n\t ', commandMode='prompt'))),
                raw_row(2, attachment_line('u-2', q([{'type': 'text', 'text': ''}, image], commandMode='prompt'))),
                raw_row(3, attachment_line('u-3', q('<task-notification>done</task-notification>', origin={'kind': 'task-notification'}, commandMode='task-notification'))),
                raw_row(4, attachment_line('u-4', q('<task-notification>done</task-notification>', commandMode='task-notification'))),
                raw_row(5, attachment_line('u-5', q('Status, please.', origin={'kind': 'coordinator'}, isMeta=True))),
                raw_row(6, attachment_line('u-6', q('<teammate-message>ok</teammate-message>', origin={'kind': 'peer'}, commandMode='prompt'))),
                raw_row(7, attachment_line('u-7', q('From a later sender.', origin={'kind': 'a-later-kind'}))),
                raw_row(8, attachment_line(None, q('A line with no uuid.', commandMode='prompt')))]
        parts = self.run_body('parts', rows)
        got = [(int(p['offset']), int(p['part_index']), p['role'], p['part_type'], p['text'], p['tool_input'], p['tool_name'], p['part_uid']) for p in parts]
        self.assertEqual(got, [
            (0, 0, 'user', 'text', 'Check the build.', 'queued:human', '', 'u-0:0'),
            (2, 0, 'user', 'text', '', 'queued:human', '', 'u-2:0'),
            (2, 1, 'user', 'image', '', 'queued:human', '', 'u-2:1'),
            (3, 0, 'user', 'text', '<task-notification>done</task-notification>', 'queued:task-notification', '', 'u-3:0'),
            (4, 0, 'user', 'text', '<task-notification>done</task-notification>', 'queued:task-notification', '', 'u-4:0'),
            (5, 0, 'agent', 'text', 'Status, please.', 'queued:coordinator', '', 'u-5:0'),
            (6, 0, 'agent', 'text', '<teammate-message>ok</teammate-message>', 'queued:peer', '', 'u-6:0'),
            (7, 0, 'agent', 'text', 'From a later sender.', 'queued:a-later-kind', '', 'u-7:0'),
            (8, 0, 'user', 'text', 'A line with no uuid.', 'queued:human', '', 'line-8:8:0'),
        ])
        origins = [({'origin': {'kind': 'human'}}, 'user'), ({'origin': {'kind': 'task-notification'}}, 'user'), ({'commandMode': 'task-notification'}, 'user'),
                   ({'origin': {'kind': 'coordinator'}}, 'agent'), ({'origin': {'kind': 'peer'}}, 'agent'), ({'origin': {'kind': 'a-later-kind'}}, 'agent')]
        images = [raw_row(10 + i, attachment_line(f'm-{i}', q([image], **a))) for i, (a, _) in enumerate(origins)]
        media = self.run_body('media', rows + images)
        self.assertEqual([(int(m['offset']), int(m['part_index']), int(m['item_index']), m['part_uid'], m['role'], m['kind'], m['mime'])
                          for m in media], [(2, 1, 0, 'u-2:1', 'user', 'image', 'image/png')]
                         + [(10 + i, 0, 0, f'm-{i}:0', role, 'image', 'image/png') for i, (_, role) in enumerate(origins)])

    def test_claude_code_notes(self):
        rendered = [{'content': '<system-reminder>\nThe user changed notes.md.\n</system-reminder>'}]
        cases = [
            (attachment_line('n-0', {'type': 'edited_text_file', 'filename': '/w/notes.md', 'snippet': 'x'}, rendered=rendered),
             'edited_text_file', '<system-reminder>\nThe user changed notes.md.\n</system-reminder>', 0),
            (attachment_line('n-1', {'type': 'edited_text_file', 'filename': '/w/notes.md', 'snippet': 'TZ = "UTC"'}), 'edited_text_file', '/w/notes.md\n\nTZ = "UTC"', 0),
            (attachment_line('n-2', {'type': 'file', 'filename': '/w/a.md', 'content': {'type': 'text', 'file': {'content': '# A'}}}), 'file', '/w/a.md\n\n# A', 0),
            (attachment_line('n-3', {'type': 'nested_memory', 'path': '/w/t/CLAUDE.md', 'content': {'content': 'Use UTC.'}}), 'nested_memory', '/w/t/CLAUDE.md\n\nUse UTC.', 0),
            (attachment_line('n-4', {'type': 'plan_file_reference', 'planFilePath': '/w/plan.md', 'planContent': '1. Pin it.'}), 'plan_file_reference', '/w/plan.md\n\n1. Pin it.', 0),
            (attachment_line('n-5', {'type': 'opened_file_in_ide', 'filename': '/w/src/a.py'}), 'opened_file_in_ide', '/w/src/a.py', 0),
            (attachment_line('n-6', {'type': 'compact_file_reference', 'filename': '/w/src/a.py'}), 'compact_file_reference', '/w/src/a.py', 0),
            (attachment_line('n-7', {'type': 'file', 'filename': '/w/empty.md'}), 'file', '/w/empty.md', 0),
            ({'type': 'system', 'uuid': 'n-9', 'subtype': 'api_error', 'error': {'formatted': 'API error 529: overloaded'}}, 'api_error', 'API error 529: overloaded', 1),
            ({'type': 'system', 'uuid': 'n-10', 'subtype': 'model_refusal_no_fallback', 'content': '', 'apiRefusalExplanation': 'Refused.'},
             'model_refusal_no_fallback', 'Refused.', 1),
            ({'type': 'system', 'uuid': 'n-11', 'subtype': 'local_command', 'content': '<command-name>/model</command-name>'}, 'local_command',
             '<command-name>/model</command-name>', 0),
            ({'type': 'system', 'uuid': 'n-12', 'subtype': 'agents_killed'}, 'agents_killed', '', 0),
        ]
        plan_mode = {'type': 'plan_mode', 'reminderType': 'full', 'planExists': False}
        rows = [raw_row(i, obj) for i, (obj, _, _, _) in enumerate(cases)] + [raw_row(len(cases), attachment_line('n-8', plan_mode))]
        parts = self.run_body('parts', rows)
        self.assertEqual({(p['role'], p['part_type'], p['tool_name']) for p in parts}, {('system', 'note', '')})
        got = [(p['tool_input'], p['text'], int(p['is_error'])) for p in parts]
        self.assertEqual(got[:-1], [(kind, text, error) for _, kind, text, error in cases])
        self.assertEqual(got[-1][0], 'plan_mode')
        self.assertEqual(json.loads(got[-1][1]), plan_mode)

    def test_codex_notes(self):
        rows = [raw_row(0, {'type': 'compacted', 'payload': {'message': '', 'replacement_history': [{'type': 'message', 'content': 'Kept.'}]}}, 'codex'),
                raw_row(1, {'type': 'event_msg', 'payload': {'type': 'thread_rolled_back', 'num_turns': 1}}, 'codex'),
                raw_row(2, {'type': 'event_msg', 'payload': {'type': 'error', 'message': 'The stream ended early.'}}, 'codex'),
                raw_row(3, {'type': 'compacted', 'payload': {'message': 'A copy.'}}, 'codex', copied=1)]
        parts = self.run_body('parts', rows)
        got = [(int(p['offset']), p['role'], p['part_type'], p['tool_input'], p['text'], int(p['is_error']), p['part_uid']) for p in parts]
        self.assertEqual(got[0], (0, 'system', 'note', 'compacted', '', 0, 'line-0:0:0'))
        self.assertEqual(got[1][:4], (1, 'system', 'note', 'thread_rolled_back'))
        self.assertEqual(json.loads(got[1][4]), {'type': 'thread_rolled_back', 'num_turns': 1})
        self.assertEqual(got[2], (2, 'system', 'note', 'error', 'The stream ended early.', 1, 'line-2:2:0'))
        self.assertEqual(len(got), 3)


class AfterViews(unittest.TestCase):
    """The history steps of migrate never stop it (docs/specs/app-shots D5)."""

    def fake(self, answer='', fail=None):
        calls = []

        def query(sql, params=None):
            calls.append((sql, params))  # the fake records each call
            if fail and fail(sql):
                raise SystemExit('ClickHouse error: invented failure')
            return answer if 'FORMAT JSONEachRow' in sql and 'line_type' in sql else ''
        return query, calls

    def test_unknown_types_print_a_warning_with_the_limits(self):
        unknown = json.dumps({'harness': 'codex', 'line_type': 'event_msg', 'subtype': 'a_later_event', 'lines': 3})
        known = json.dumps({'harness': 'claude-code', 'line_type': 'user', 'subtype': '', 'lines': 9})
        query, calls = self.fake(answer=f'{unknown}\n{known}\n')
        printed = []
        history.after_views(query, out=printed.append)
        check = next(sql for sql, _ in calls if 'line_type' in sql)
        self.assertIn('INTERVAL 7 DAY', check)
        self.assertIn("max_execution_time = 10, timeout_overflow_mode = 'break'", check)
        self.assertEqual(len(printed), 1)
        self.assertIn('codex event_msg a_later_event (3 lines)', printed[0])
        self.assertNotIn('claude-code user', printed[0])

    def test_a_failure_prints_a_note_and_does_not_raise(self):
        query, _ = self.fake(fail=lambda sql: True)
        printed = []
        history.after_views(query, out=printed.append)
        self.assertTrue(printed and 'did not run' in printed[0])

    def test_a_runtime_error_prints_a_note_and_does_not_raise(self):
        def query(sql, params=None):
            raise RuntimeError('invented failure')
        printed = []
        history.after_views(query, out=printed.append)
        self.assertEqual(len(printed), 2)

    def test_the_test_call_has_no_limit(self):
        query, calls = self.fake()
        history.unknown_types(query)
        self.assertNotIn('max_execution_time', calls[0][0])
        self.assertNotIn('INTERVAL', calls[0][0])



class BackfillSteps(unittest.TestCase):
    """The one-time backfill of migrate with a fake query (docs/specs/app-shots D6)."""

    def fake(self, done='0', hosts='host-a\nhost-b\n', fail=None):
        calls = []

        def query(sql, params=None):
            calls.append((sql, params))  # the fake records each call
            if fail and fail(sql):
                raise SystemExit('ClickHouse error: invented failure')
            if sql.startswith('SELECT count() FROM idb.backfills'):
                return done + '\n'
            if sql.startswith('DESCRIBE TABLE'):
                return 'ts\tDateTime64(3)\nsession_id\tString\n'
            if sql.startswith('SELECT DISTINCT host'):
                return hosts
            return ''
        return query, calls

    def test_the_backfill_types_are_part_rows_of_the_registry(self):
        parts = {(r['harness'], r['line_type'], r['subtype']) for r in history.history_types() if r['handling'] == history.Handling.PART}
        names = [(harness, line_type, subtype) for (harness, line_type), subtypes in history.BACKFILL_TYPES.items() for subtype in subtypes]
        self.assertEqual(len(names), 30)
        self.assertEqual([n for n in names if n not in parts], [])

    def test_with_the_marker_nothing_runs(self):
        query, calls = self.fake(done='1')
        self.assertFalse(history.backfill(query, out=lambda text: None))
        self.assertEqual(len(calls), 1)

    def test_one_call_per_host_and_bucket_then_the_marker(self):
        query, calls = self.fake()
        self.assertTrue(history.backfill(query, out=lambda text: None))
        batches = [(sql, params) for sql, params in calls if 'history_batch' in sql]
        self.assertEqual(len(batches), 64)
        self.assertEqual({(p['host'], p['bucket']) for _, p in batches}, {(h, b) for h in ('host-a', 'host-b') for b in range(32)})
        self.assertNotIn('host-a', batches[0][0])
        self.assertIn('host = {host:String}', batches[0][0])
        self.assertIn('NOT IN', batches[0][0])
        self.assertTrue(calls[-1][0].startswith('INSERT INTO idb.backfills'))

    def test_a_failed_batch_writes_no_marker_and_migrate_goes_on(self):
        query, calls = self.fake(fail=lambda sql: 'history_batch' in sql)
        printed = []
        history.after_views(query, out=printed.append)
        self.assertFalse(any(sql.startswith('INSERT INTO idb.backfills') for sql, _ in calls))
        self.assertTrue(any('next ./intellagents up tries again' in text for text in printed))

    def test_a_runtime_error_in_a_batch_writes_no_marker_and_migrate_goes_on(self):
        query, calls = self.fake()

        def failing(sql, params=None):
            if 'history_batch' in sql:
                raise RuntimeError('invented failure')
            return query(sql, params)
        printed = []
        history.after_views(failing, out=printed.append)
        self.assertFalse(any(sql.startswith('INSERT INTO idb.backfills') for sql, _ in calls))
        self.assertTrue(any('next ./intellagents up tries again' in text for text in printed))


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class BackfillRunsOnce(unittest.TestCase):
    def test_a_second_run_adds_no_row(self):
        query = http_query(str(ENDPOINT), 'idb-history-backfill-' + uuid4().hex)
        query("CREATE TEMPORARY TABLE history_raw AS idb.raw_lines ENGINE = ReplacingMergeTree(ingested_at) ORDER BY (host, file_key, offset)")
        query('CREATE TEMPORARY TABLE history_parts AS idb.parts ENGINE = Memory')
        query('CREATE TEMPORARY TABLE history_media AS idb.media ENGINE = Memory')
        image = {'type': 'image', 'source': {'type': 'base64', 'media_type': 'image/png', 'data': PNG_B64}}
        rows = [raw_row(0, attachment_line('b-0', {'type': 'queued_command', 'prompt': [image, {'type': 'text', 'text': 'Look.'}], 'commandMode': 'prompt'})),
                raw_row(1, {'type': 'system', 'uuid': 'b-1', 'subtype': 'local_command', 'content': '/model'}),
                raw_row(2, {'type': 'user', 'uuid': 'b-2', 'message': {'role': 'user', 'content': 'Not a backfill type.'}}),
                raw_row(3, {'type': 'compacted', 'payload': {'message': ''}}, 'codex')]
        rows = [{**row, 'host': 'fixture-host'} for row in rows]
        query('INSERT INTO history_raw FORMAT JSONEachRow\n' + '\n'.join(json.dumps(row) for row in rows))
        statements = history.backfill_queries(history.view_columns(query, 'parts'), history.view_columns(query, 'media'),
                                              raw='history_raw', parts='history_parts', media='history_media')
        counts = []
        for _ in range(2):
            for bucket in range(32):
                for statement in statements:
                    query(statement, params={'host': 'fixture-host', 'bucket': bucket})
            counts.append((query('SELECT count() FROM history_parts').strip(), query('SELECT count() FROM history_media').strip()))
        self.assertEqual(counts[0], ('4', '1'))
        self.assertEqual(counts[1], counts[0])


if __name__ == '__main__':
    unittest.main()
