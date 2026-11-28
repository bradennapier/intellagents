"""Check the hook part parser with a temporary table on a test ClickHouse server.

Set IDB_TEST_CLICKHOUSE_URL to the test server's HTTP URL. Apply 001-schema.sql
and 095-worktree-name.sql there first.
"""
import json
import os
from pathlib import Path
import unittest
from urllib.parse import urlencode, urlsplit, urlunsplit
from urllib.request import Request, urlopen
from uuid import uuid4


ENDPOINT = os.environ.get('IDB_TEST_CLICKHOUSE_URL')
ROOT = Path(__file__).resolve().parents[1]


@unittest.skipUnless(ENDPOINT, 'IDB_TEST_CLICKHOUSE_URL is unset')
class HookParts(unittest.TestCase):
    def query(self, sql):
        endpoint = urlsplit(ENDPOINT)
        params = urlencode({'session_id': self.fixture, 'session_timeout': 10})
        url = urlunsplit(endpoint._replace(query='&'.join(filter(None, (endpoint.query, params)))))
        with urlopen(Request(url, data=sql.encode()), timeout=10) as response:
            return [json.loads(line) for line in response.read().splitlines()]

    def test_hook_records_become_parts_except_collector_hooks(self):
        self.fixture = 'idb-hook-test-' + uuid4().hex
        self.query('CREATE TEMPORARY TABLE raw_hook_fixtures AS idb.raw_lines ENGINE = Memory')

        def native(uid, kind, **fields):
            return {'type': 'attachment', 'uuid': uid, 'attachment': {'type': kind, 'hookEvent': 'Stop', **fields}}

        records = [
            ('.claude', native('stop', 'hook_non_blocking_error', hookName='Stop', command='/bin/python3 /home/u/intelligents-db/idb kick', exitCode=127, durationMs=42, stderr='Could not start.')),
            ('.claude', native('context', 'hook_additional_context', content=['First note.', 'Second note.'])),
            ('.claude', native('success', 'hook_success', command='/bin/custom --token example-private-argument', exitCode=0, stdout='Used local cache.')),
            ('idb-hook', {'type': 'idb_hook', 'event': 'SessionEnd', 'emitter': '/opt/bin/idb', 'launcher': '/usr/bin/python3', 'emitterVersion': '0.4.1'}),
            ('idb-hook', {'type': 'idb_hook', 'event': 'SessionEnd', 'emitter': '/opt/bin/idb', 'launcher': '/usr/bin/python3', 'emitterVersion': '0.4.1'}),
            ('.claude', {'type': 'user', 'uuid': 'normal-user', 'message': {'role': 'user', 'content': 'This mentions hook_success.'}}),
            ('.claude', {'type': 'idb_hook', 'event': 'Stop'}),
            ('.claude', native('collector', 'hook_non_blocking_error', hookName='Stop', command='/usr/bin/python3 /home/u/.local/share/intellagents/collector kick',
                               exitCode=127, durationMs=4, stderr='Could not start.')),
        ]
        rows = [dict(ts='2026-11-18 12:00:00.000', host='fixture', harness='claude-code', profile=profile,
                     client_version='2.1.326' if profile == '.claude' else '', file_key=profile,
                     offset=offset, session_id='test-session', line=json.dumps(record))
                for offset, (profile, record) in enumerate(records)]
        self.query('INSERT INTO raw_hook_fixtures FORMAT JSONEachRow\n' + '\n'.join(json.dumps(row) for row in rows))

        body = (ROOT / 'stack/sql/mv/parts.sql').read_text().replace('__SRC__', 'raw_hook_fixtures')
        parts = self.query(f'SELECT * FROM ({body}) ORDER BY offset FORMAT JSONEachRow')
        # The firing lines (offsets 3 and 4) and the hook of the collector (offset 7) make no part.
        self.assertEqual([int(p['offset']) for p in parts], [0, 1, 2, 5])
        self.assertEqual([p['part_type'] for p in parts], ['hook', 'hook', 'hook', 'text'])
        self.assertEqual([p['part_uid'] for p in parts[:3]], ['stop:0', 'context:0', 'success:0'])
        self.assertEqual([p['text'] for p in parts[:3]], ['Could not start.', 'First note.\n\nSecond note.', 'Used local cache.'])
        self.assertEqual([p['is_error'] for p in parts[:3]], [1, 0, 0])
        self.assertEqual([sorted(json.loads(p['tool_input'])) for p in parts[:3]],
                         [['clientVersion', 'durationMs', 'exitCode', 'kind', 'launcher', 'name', 'source']] * 3)
        self.assertNotIn('example-private-argument', json.dumps(parts))
